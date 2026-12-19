import { Processor, WorkerHost } from '@nestjs/bullmq'
import { Injectable, Logger } from '@nestjs/common'
import { Job } from 'bullmq'

import { QUEUE_ATTENDANCE_NOTICE } from '../../infrastructure/bullmq/bull.module'
import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { PushService } from '../push/push.service'
import { SmsService } from '../push/sms.service'

export interface AbsenceNoticeJob {
  studentId: string
  /** День отметки, YYYY-MM-DD */
  date: string
  /** Есть только у «не был на уроке»: какой предмет пропущен */
  subjectId?: string
}

/**
 * Сообщает родителям, что ребёнка отметили отсутствующим (push + запись в «Оповещения»).
 *
 * Задание ставится с задержкой (см. AttendanceService): учитель отмечает класс тапами, и случайное «Нет»,
 * которое он тут же исправил, не должно пугать родителя. К моменту выполнения отметка перечитывается:
 * если ученика уже отметили иначе, ничего не уходит.
 */
@Processor(QUEUE_ATTENDANCE_NOTICE)
@Injectable()
export class AttendanceNoticeProcessor extends WorkerHost {
  private readonly logger = new Logger(AttendanceNoticeProcessor.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
    private readonly sms: SmsService,
  ) {
    super()
  }

  async process(job: Job<AbsenceNoticeJob>): Promise<'sent' | 'skipped'> {
    const { studentId, date, subjectId } = job.data
    return subjectId
      ? this.notifyLessonAbsence(studentId, date, subjectId)
      : this.notifyAbsence(studentId, date)
  }

  async notifyAbsence(studentId: string, day: string): Promise<'sent' | 'skipped'> {
    const attendance = await this.prisma.attendance.findUnique({
      where: { studentId_date: { studentId, date: new Date(day) } },
      select: { status: true },
    })
    if (!attendance || attendance.status !== 'ABSENT') return 'skipped'

    // Один раз в день: если родителям об этом дне уже сообщали (учитель переставил «Нет» после «Есть»), не повторяем.
    if (await this.alreadyTold({ kind: 'absence', studentId, date: day })) return 'skipped'

    const [, m, d] = day.split('-')
    return this.tellParents(
      studentId,
      'Отсутствие в школе',
      (name) =>
        `${name}: сегодня (${d}.${m}) отмечено отсутствие в школе. Если вы об этом не знали, свяжитесь с классным руководителем.`,
      { kind: 'absence', studentId, date: day },
    )
  }

  async notifyLessonAbsence(studentId: string, day: string, subjectId: string): Promise<'sent' | 'skipped'> {
    const date = new Date(day)
    const lesson = await this.prisma.lessonAbsence.findUnique({
      where: { studentId_subjectId_date: { studentId, subjectId, date } },
      select: { subject: { select: { name: true } } },
    })
    if (!lesson) return 'skipped'
    // Отметили весь день — об этом сообщает уведомление о дне (или это уважительная причина)
    const wholeDay = await this.prisma.attendance.findUnique({
      where: { studentId_date: { studentId, date } },
      select: { status: true },
    })
    if (wholeDay && wholeDay.status !== 'PRESENT') return 'skipped'

    const data = { kind: 'lesson-absence', studentId, date: day, subjectId }
    if (await this.alreadyTold(data)) return 'skipped'

    const [, m, d] = day.split('-')
    return this.tellParents(
      studentId,
      'Пропуск урока',
      (name) =>
        `${name}: сегодня (${d}.${m}) отмечено отсутствие на уроке «${lesson.subject.name}». Если вы об этом не знали, свяжитесь с классным руководителем.`,
      data,
    )
  }

  /** Было ли уже такое уведомление (все поля data совпадают) за последние двое суток. */
  private async alreadyTold(data: Record<string, string>): Promise<boolean> {
    const found = await this.prisma.notification.findFirst({
      where: {
        createdAt: { gte: new Date(Date.now() - 48 * 3600 * 1000) },
        AND: Object.entries(data).map(([key, value]) => ({ payload: { path: [key], equals: value } })),
      },
      select: { id: true },
    })
    return !!found
  }

  private async tellParents(
    studentId: string,
    title: string,
    body: (name: string) => string,
    data: Record<string, string>,
  ): Promise<'sent' | 'skipped'> {
    const student = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: {
        firstName: true,
        lastName: true,
        status: true,
        motherPhone: true,
        fatherPhone: true,
        parents: { where: { isActive: true }, select: { phone: true } },
        extraParents: { where: { isActive: true }, select: { phone: true } },
      },
    })
    if (!student || student.status !== 'ACTIVE') return 'skipped'

    const text = body(`${student.lastName} ${student.firstName}`.trim())

    await this.push.sendToStudentParents(studentId, { title, body: text, data })

    // Место для SMS: пока провайдера нет, SmsService ничего не отправляет (см. sms.service.ts).
    const phones = [
      student.motherPhone,
      student.fatherPhone,
      ...[...student.parents, ...student.extraParents].map((p) => p.phone),
    ].filter((p): p is string => !!p)
    await this.sms.send(phones, text).catch((e) =>
      this.logger.warn(`SMS об отсутствии не отправлено: ${(e as Error).message}`),
    )
    return 'sent'
  }
}
