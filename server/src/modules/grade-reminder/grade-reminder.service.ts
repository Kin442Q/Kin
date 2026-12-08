import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { PushService } from '../push/push.service'
import {
  DEFAULT_NO_SCHEDULE_TIME,
  isDayOff,
  isFollowupDue,
  isOutsideTerms,
  isSendTime,
  lastLessonEnd,
  LessonSlot,
  lessonsToday,
  parseDelayMinutes,
  parseReminderTime,
  ReminderTime,
  SchoolClock,
  schoolClock,
  schoolDayStart,
  toMinutes,
} from './grade-reminder.rules'

/**
 * Язык пользователя сервер не хранит, поэтому тексты сразу на двух языках: таджикский и русский.
 */
export const REMINDER_TITLE = 'Баҳоҳо · Оценки'
export const REMINDER_BODY = 'Гузоштани баҳоҳоро фаромӯш накунед.\nНе забудьте поставить оценки.'
export const FOLLOWUP_BODY =
  'Имрӯз шумо ҳанӯз дар журнал чизе қайд накардаед.\nСегодня вы ещё ничего не отметили в журнале.'

/** data.kind в push: по нему приложение открывает журнал (mobile/src/lib/noticeRoute.ts). */
export const REMINDER_KIND = 'grade-reminder'

/** Ключ «не больше раза в день» для второго напоминания (у утреннего — REMINDER_KIND). */
const FOLLOWUP_KEY = 'grade-followup'

export interface ReminderSummary {
  date: string
  /** Почему не отправляли вообще никому */
  skipped?: 'disabled' | 'sunday' | 'not-send-time'
  /** Кому отправлено сейчас (запись в «Оповещениях»; push — тем, у кого телефон зарегистрирован) */
  notified: number
  /** Кому сегодня уже отправляли */
  alreadySent: number
  /** Пропущены: у школы каникулы */
  holiday: number
  /** Пропущены: по расписанию сегодня нет уроков (в субботу — и те, про кого расписания нет) */
  noLessons: number
}

export interface FollowupSummary {
  date: string
  skipped?: 'disabled' | 'sunday'
  notified: number
}

/** Учитель, у которого сегодня учебный день. lessons = null — расписание про него молчит (не в субботу). */
interface WorkingTeacher {
  id: string
  lessons: LessonSlot[] | null
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10)

/**
 * Напоминания учителям поставить оценки.
 *
 *  - утреннее: всем, у кого сегодня учебный день;
 *  - второе: после последнего урока тем, кто за сегодня ничего не отметил (см. activeSince).
 *
 * Получают: активные учителя активных не демо школ, у которых включён «Журнал оценок».
 * Не получают: в воскресенье, на каникулах (вне учебных периодов) и в день без уроков по расписанию. В субботу
 * получают только те, чей урок в этот день есть в расписании (см. isDayOff).
 * Каждое — не больше одного раза в день на учителя: это обеспечивает PushService.sendToUsersOnce.
 */
@Injectable()
export class GradeReminderService {
  private readonly logger = new Logger(GradeReminderService.name)
  /** Время утреннего напоминания; null — выключено (GRADE_REMINDER_TIME=off) */
  readonly time: ReminderTime | null
  /** Второе напоминание через столько минут после уроков; null — выключено */
  readonly followupDelay: number | null
  /** Когда слать второе, если расписания нет; null — таким учителям не слать */
  readonly noScheduleTime: ReminderTime | null

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
    config: ConfigService,
  ) {
    const read = <T extends { invalid: boolean }>(env: string, key: string, parse: (raw?: string) => T): T => {
      const raw = config.get<string>(key)
      const parsed = parse(raw)
      if (parsed.invalid) this.logger.warn(`${env} «${raw}» не распознано, используется значение по умолчанию`)
      return parsed
    }
    this.time = read('GRADE_REMINDER_TIME', 'reminders.gradeTime', (raw) => parseReminderTime(raw)).time
    this.followupDelay = read('GRADE_FOLLOWUP_DELAY_MINUTES', 'reminders.followupDelay', parseDelayMinutes).minutes
    this.noScheduleTime = read('GRADE_FOLLOWUP_NO_SCHEDULE_TIME', 'reminders.noScheduleTime', (raw) =>
      parseReminderTime(raw, DEFAULT_NO_SCHEDULE_TIME),
    ).time
  }

  /** Утреннее напоминание. */
  async run(now: Date = new Date()): Promise<ReminderSummary> {
    const today = schoolClock(now)
    const summary: ReminderSummary = { date: today.date, notified: 0, alreadySent: 0, holiday: 0, noLessons: 0 }

    if (!this.time) return { ...summary, skipped: 'disabled' }
    if (today.weekday === 7) return { ...summary, skipped: 'sunday' }
    if (!isSendTime(today.minutes, this.time)) return { ...summary, skipped: 'not-send-time' }

    const { working, holiday, noLessons } = await this.teachersToday(today)
    summary.holiday = holiday
    summary.noLessons = noLessons

    summary.notified = await this.push.sendToUsersOnce(
      working.map((t) => t.id),
      `${REMINDER_KIND}:${today.date}`,
      { title: REMINDER_TITLE, body: REMINDER_BODY, data: { kind: REMINDER_KIND, date: today.date } },
    )
    summary.alreadySent = working.length - summary.notified

    this.logger.log(
      `Напоминание об оценках за ${today.date}: отправлено ${summary.notified}, уже было ${summary.alreadySent}, ` +
        `каникулы ${summary.holiday}, нет уроков ${summary.noLessons}`,
    )
    return summary
  }

  /**
   * Второе напоминание. Вызывается раз в несколько минут: берёт тех, у кого сейчас подошёл срок (уроки кончились),
   * и из них тех, кто за сегодня ничего не отметил.
   */
  async runFollowup(now: Date = new Date()): Promise<FollowupSummary> {
    const today = schoolClock(now)
    const summary: FollowupSummary = { date: today.date, notified: 0 }

    const delay = this.followupDelay
    if (delay === null) return { ...summary, skipped: 'disabled' }
    if (today.weekday === 7) return { ...summary, skipped: 'sunday' }

    const fallback = this.noScheduleTime ? toMinutes(this.noScheduleTime) : null
    const { working } = await this.teachersToday(today)
    const due = working
      .filter((t) => {
        const end = t.lessons ? lastLessonEnd(t.lessons) : null
        const at = end === null ? fallback : end + delay
        return at !== null && isFollowupDue(today.minutes, at)
      })
      .map((t) => t.id)
    if (!due.length) return summary

    const key = `${FOLLOWUP_KEY}:${today.date}`
    const sent = await this.push.sentOnce(due, key)
    const waiting = due.filter((id) => !sent.has(id))
    if (!waiting.length) return summary

    const active = await this.activeSince(waiting, schoolDayStart(today.date))
    summary.notified = await this.push.sendToUsersOnce(
      waiting.filter((id) => !active.has(id)),
      key,
      { title: REMINDER_TITLE, body: FOLLOWUP_BODY, data: { kind: REMINDER_KIND, date: today.date } },
    )

    if (summary.notified) {
      this.logger.log(`Напоминание после уроков за ${today.date}: отправлено ${summary.notified}`)
    }
    return summary
  }

  /**
   * Кто из учителей с этого момента что-то отметил: оценка, посещаемость, домашнее задание или его проверка,
   * итоговая оценка, дневник, материал к уроку. Вход в приложение и переписка в чате не в счёт.
   */
  private async activeSince(ids: string[], since: Date): Promise<Set<string>> {
    const who = { in: ids }
    const fresh = { gte: since }

    const [grades, attendance, homework, checks, termGrades, diary, kidNotes, materials, lessons] = await Promise.all([
      this.prisma.grade.findMany({
        where: { authorId: who, createdAt: fresh },
        select: { authorId: true },
        distinct: ['authorId'],
      }),
      this.prisma.attendance.findMany({
        where: { markedById: who, updatedAt: fresh },
        select: { markedById: true },
        distinct: ['markedById'],
      }),
      this.prisma.homework.findMany({
        where: { authorId: who, updatedAt: fresh },
        select: { authorId: true },
        distinct: ['authorId'],
      }),
      this.prisma.homeworkSubmission.findMany({
        where: { markedById: who, updatedAt: fresh },
        select: { markedById: true },
        distinct: ['markedById'],
      }),
      this.prisma.termGrade.findMany({
        where: { setById: who, setAt: fresh },
        select: { setById: true },
        distinct: ['setById'],
      }),
      this.prisma.diaryEntry.findMany({
        where: { authorId: who, updatedAt: fresh },
        select: { authorId: true },
        distinct: ['authorId'],
      }),
      this.prisma.kidNote.findMany({
        where: { authorId: who, updatedAt: fresh },
        select: { authorId: true },
        distinct: ['authorId'],
      }),
      this.prisma.lessonMaterial.findMany({
        where: { authorId: who, createdAt: fresh },
        select: { authorId: true },
        distinct: ['authorId'],
      }),
      this.prisma.lessonAbsence.findMany({
        where: { markedById: who, createdAt: fresh },
        select: { markedById: true },
        distinct: ['markedById'],
      }),
    ])

    return new Set(
      [
        ...[...grades, ...homework, ...diary, ...kidNotes, ...materials].map((r) => r.authorId),
        ...[...attendance, ...checks, ...lessons].map((r) => r.markedById),
        ...termGrades.map((r) => r.setById),
      ].filter((id): id is string => !!id),
    )
  }

  /** Учителя, у которых сегодня учебный день: не каникулы и есть уроки (или расписания нет). */
  private async teachersToday(
    today: SchoolClock,
  ): Promise<{ working: WorkingTeacher[]; holiday: number; noLessons: number }> {
    const result = { working: [] as WorkingTeacher[], holiday: 0, noLessons: 0 }

    const teachers = await this.prisma.user.findMany({
      where: {
        role: 'TEACHER',
        isActive: true,
        kindergarten: {
          isActive: true,
          isDemo: false,
          type: 'SCHOOL',
          // «Журнал оценок» включён по умолчанию: пропускаем только школы, где его выключили
          features: { none: { key: 'grades', enabled: false } },
        },
      },
      select: { id: true, kindergartenId: true, groupId: true, teachingGroups: { select: { id: true } } },
    })
    if (!teachers.length) return result

    const schoolIds = [...new Set(teachers.map((t) => t.kindergartenId!))]
    const withGroups = teachers.map((t) => ({
      id: t.id,
      schoolId: t.kindergartenId!,
      groupIds: [t.groupId, ...t.teachingGroups.map((g) => g.id)].filter((id): id is string => !!id),
    }))

    const [terms, scheduleOff, lessons] = await Promise.all([
      this.prisma.term.findMany({
        where: { kindergartenId: { in: schoolIds } },
        select: { kindergartenId: true, startDate: true, endDate: true },
      }),
      // Раздел «Расписание» выключен — то, что в нём осталось, не считаем действующим
      this.prisma.kindergartenFeature.findMany({
        where: { kindergartenId: { in: schoolIds }, key: 'schedule', enabled: false },
        select: { kindergartenId: true },
      }),
      this.prisma.scheduleItem.findMany({
        where: {
          OR: [
            { teacherId: { in: withGroups.map((t) => t.id) } },
            { groupId: { in: [...new Set(withGroups.flatMap((t) => t.groupIds))] } },
          ],
        },
        select: { groupId: true, teacherId: true, dayOfWeek: true, endTime: true },
      }),
    ])

    const holidaySchools = new Set(
      schoolIds.filter((schoolId) =>
        isOutsideTerms(
          today.date,
          terms
            .filter((t) => t.kindergartenId === schoolId)
            .map((t) => ({ startDate: isoDay(t.startDate), endDate: isoDay(t.endDate) })),
        ),
      ),
    )
    const noScheduleSchools = new Set(scheduleOff.map((f) => f.kindergartenId))

    for (const teacher of withGroups) {
      if (holidaySchools.has(teacher.schoolId)) {
        result.holiday += 1
        continue
      }
      const mine = noScheduleSchools.has(teacher.schoolId) ? null : lessonsToday(teacher, lessons, today.weekday)
      if (isDayOff(mine, today.weekday)) result.noLessons += 1
      else result.working.push({ id: teacher.id, lessons: mine })
    }
    return result
  }
}
