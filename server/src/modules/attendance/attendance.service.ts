import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common'
import { InjectQueue } from '@nestjs/bullmq'
import { Queue } from 'bullmq'
import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { RedisService } from '../../infrastructure/redis/redis.service'
import { QUEUE_ATTENDANCE_NOTICE } from '../../infrastructure/bullmq/bull.module'
import { MarkAttendanceDto, MarkLessonAbsenceDto } from './dto/attendance.dto'
import type { AbsenceNoticeJob } from './attendance-notice.processor'
import type { AuthUser } from '../../common/types/jwt-payload'

/** Через сколько сообщать родителям об отсутствии (секунды): время исправить случайный тап. */
const ABSENCE_NOTICE_DELAY_SECONDS = Number(
  process.env.ABSENCE_NOTICE_DELAY_SECONDS ?? 180,
)

/** Сегодняшний день школы (YYYY-MM-DD) по времени Душанбе, а не сервера. */
const schoolToday = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dushanbe',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())

@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @InjectQueue(QUEUE_ATTENDANCE_NOTICE) private readonly noticeQ: Queue,
  ) {}

  /** Все классы, которые ведёт учитель: основная группа + M:N teachingGroups. */
  private async teacherGroupIds(user: AuthUser): Promise<string[]> {
    const me = await this.prisma.user.findUnique({
      where: { id: user.sub },
      select: { groupId: true, teachingGroups: { select: { id: true } } },
    })
    return Array.from(
      new Set(
        [me?.groupId, ...(me?.teachingGroups.map((g) => g.id) ?? [])].filter(
          (x): x is string => !!x,
        ),
      ),
    )
  }

  /**
   * Журнал посещаемости по дню/группе.
   * TEACHER ограничен своими классами (основным + назначенными). ADMIN — садиком.
   */
  async listByDay(user: AuthUser, params: { date: string; groupId?: string }) {
    const day = new Date(params.date)

    let groupWhere: Record<string, unknown> = {}
    if (user.role === 'TEACHER') {
      const allowed = await this.teacherGroupIds(user)
      if (allowed.length === 0) return []
      // если запрошен конкретный свой класс — он; иначе все его классы
      groupWhere =
        params.groupId && allowed.includes(params.groupId)
          ? { groupId: params.groupId }
          : { groupId: { in: allowed } }
    } else if (params.groupId) {
      groupWhere = { groupId: params.groupId }
    }

    return this.prisma.attendance.findMany({
      where: {
        date: day,
        ...groupWhere,
        ...(user.kindergartenId
          ? { student: { kindergartenId: user.kindergartenId } }
          : {}),
      },
      include: {
        student: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            photoUrl: true,
          },
        },
      },
      orderBy: [{ student: { lastName: 'asc' } }],
    })
  }

  /**
   * Класс по id, если пользователю можно в его школу: нет класса — 404, чужая школа — 403.
   * Владелец платформы (без школы) проходит к любому классу.
   */
  private async groupOfOwnSchool(user: AuthUser, groupId: string) {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { id: true, kindergartenId: true },
    })
    if (!group) throw new NotFoundException('Класс не найден')
    if (user.kindergartenId && group.kindergartenId !== user.kindergartenId) {
      throw new ForbiddenException('Класс из другой школы')
    }
    return group
  }

  /**
   * Пропуски одного класса за период: все отметки, кроме «присутствует».
   * TEACHER — только свой класс, остальные — класс своей школы.
   *
   * С subjectId (журнал предмета) добавляются «не был на уроке» этого предмета, с пометкой lesson.
   * Без него ответ прежний: старые приложения показали бы пропуск урока как пропуск всего дня.
   */
  async listAbsences(
    user: AuthUser,
    params: { groupId: string; from: string; to: string; subjectId?: string },
  ) {
    const group = await this.groupOfOwnSchool(user, params.groupId)
    if (user.role === 'TEACHER' && !(await this.teacherGroupIds(user)).includes(group.id)) {
      throw new ForbiddenException('Это не ваш класс')
    }

    const period = { gte: new Date(params.from), lte: new Date(params.to) }
    const wholeDay = await this.prisma.attendance.findMany({
      where: { groupId: group.id, date: period, status: { not: 'PRESENT' } },
      select: { studentId: true, date: true, status: true },
      orderBy: { date: 'asc' },
    })
    const { subjectId } = params
    if (!subjectId || (user.role === 'TEACHER' && !(await this.hasSubject(user, subjectId)))) {
      return wholeDay
    }

    const lessons = await this.prisma.lessonAbsence.findMany({
      where: { groupId: group.id, subjectId, date: period },
      select: { studentId: true, date: true },
      orderBy: { date: 'asc' },
    })
    // Отметка на весь день главнее отметки на урок
    const key = (a: { studentId: string; date: Date }) => `${a.studentId}|${a.date.toISOString()}`
    const covered = new Set(wholeDay.map(key))
    return [
      ...wholeDay,
      ...lessons
        .filter((a) => !covered.has(key(a)))
        .map((a) => ({ ...a, status: 'ABSENT' as const, lesson: true })),
    ]
  }

  /** Открыт ли учителю этот предмет. */
  private async hasSubject(user: AuthUser, subjectId: string): Promise<boolean> {
    const subject = await this.prisma.subject.findFirst({
      where: { id: subjectId, teachers: { some: { id: user.sub } } },
      select: { id: true },
    })
    return !!subject
  }

  /**
   * Сводка по дням и классам за период: сколько учеников отмечено и сколько из них
   * присутствуют. TEACHER видит только свои классы, остальные — свою школу.
   */
  async summary(user: AuthUser, params: { from: string; to: string; groupId?: string }) {
    let groupId: string | { in: string[] } | undefined = params.groupId
    if (user.role === 'TEACHER') {
      const allowed = await this.teacherGroupIds(user)
      if (params.groupId && !allowed.includes(params.groupId)) return []
      groupId = params.groupId ?? { in: allowed }
    }

    const rows = await this.prisma.attendance.groupBy({
      by: ['groupId', 'date', 'status'],
      where: {
        date: { gte: new Date(params.from), lte: new Date(params.to) },
        ...(groupId ? { groupId } : {}),
        ...(user.kindergartenId
          ? { student: { kindergartenId: user.kindergartenId } }
          : {}),
      },
      _count: { _all: true },
    })

    const days = new Map<
      string,
      { groupId: string; date: string; present: number; total: number }
    >()
    for (const row of rows) {
      const date = row.date.toISOString().slice(0, 10)
      const key = `${row.groupId}|${date}`
      const day = days.get(key) ?? { groupId: row.groupId, date, present: 0, total: 0 }
      day.total += row._count._all
      if (row.status === 'PRESENT') day.present += row._count._all
      days.set(key, day)
    }
    return Array.from(days.values()).sort((a, b) => a.date.localeCompare(b.date))
  }

  /**
   * Кого этот пользователь может отмечать.
   *
   * Директор школы (SUPER_ADMIN с привязкой к школе) посещаемость только смотрит.
   * SUPER_ADMIN без школы — владелец платформы, это не директор.
   */
  private async studentToMark(user: AuthUser, studentId: string) {
    if (user.role === 'SUPER_ADMIN' && user.kindergartenId) {
      throw new ForbiddenException('Директор только просматривает посещаемость')
    }

    const student = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true, groupId: true, kindergartenId: true },
    })
    if (!student) throw new NotFoundException('Ученик не найден')

    if (
      user.kindergartenId &&
      student.kindergartenId !== user.kindergartenId
    ) {
      throw new ForbiddenException('Ученик из другого садика')
    }
    if (
      user.role === 'TEACHER' &&
      !(await this.teacherGroupIds(user)).includes(student.groupId)
    ) {
      throw new ForbiddenException('Ученик не из ваших классов')
    }
    return student
  }

  /** «Не был весь день» и остальные отметки за день. Используем upsert по (studentId, date). */
  async mark(user: AuthUser, dto: MarkAttendanceDto) {
    const student = await this.studentToMark(user, dto.studentId)

    const date = new Date(dto.date)
    const a = await this.prisma.attendance.upsert({
      where: { studentId_date: { studentId: dto.studentId, date } },
      create: {
        studentId: dto.studentId,
        groupId: student.groupId,
        date,
        status: dto.status,
        note: dto.note,
        markedById: user.sub,
      },
      update: {
        status: dto.status,
        note: dto.note,
        markedById: user.sub,
      },
    })

    // Инвалидируем кэш аналитики по группе (посещаемость влияет на показатели).
    await this.redis.delByPattern(`analytics:group:${student.groupId}:*`)

    await this.scheduleAbsenceNotice(dto.studentId, date, dto.status === 'ABSENT')
    return a
  }

  /**
   * «Не был на уроке»: пропуск одного предмета за день. Посещаемость дня не меняется:
   * ученик в школе был, в отчёты это не идёт.
   */
  async markLesson(user: AuthUser, dto: MarkLessonAbsenceDto) {
    const student = await this.studentToMark(user, dto.studentId)

    const subject = await this.prisma.subject.findUnique({
      where: { id: dto.subjectId },
      select: { kindergartenId: true },
    })
    if (!subject) throw new NotFoundException('Предмет не найден')
    if (subject.kindergartenId !== student.kindergartenId) {
      throw new ForbiddenException('Предмет из другой школы')
    }
    if (user.role === 'TEACHER' && !(await this.hasSubject(user, dto.subjectId))) {
      throw new ForbiddenException('Этот предмет вам не выдан. Попросите администратора открыть доступ.')
    }

    const date = new Date(dto.date)
    const mark = { studentId: dto.studentId, subjectId: dto.subjectId, date }
    if (dto.absent) {
      await this.prisma.lessonAbsence.upsert({
        where: { studentId_subjectId_date: mark },
        create: { ...mark, groupId: student.groupId, markedById: user.sub },
        update: { markedById: user.sub },
      })
    } else {
      await this.prisma.lessonAbsence.deleteMany({ where: mark })
    }

    await this.scheduleAbsenceNotice(dto.studentId, date, dto.absent, dto.subjectId)
    return { ...mark, absent: dto.absent }
  }

  /**
   * Отсутствие сегодня → родителям уйдёт уведомление (push + «Оповещения») через несколько минут.
   *
   * - Не сегодняшние отметки (правка прошлых дней) родителей не беспокоят.
   * - Пока задание ждёт своей очереди, jobId один на ученика и день: повторные тапы «Нет» его не дублируют.
   * - Исправили отметку («Нет» → «Есть») до отправки — ожидающее задание снимается.
   * - Завершённое задание удаляется (removeOnComplete), поэтому уже ПОСЛЕ исправления человек может снова
   *   отметить «Нет», и родитель получит уведомление. От дубля по дню защищает процессор (смотрит в «Оповещения»).
   */
  private async scheduleAbsenceNotice(
    studentId: string,
    date: Date,
    absent: boolean,
    subjectId?: string,
  ): Promise<void> {
    const day = date.toISOString().slice(0, 10)
    if (day !== schoolToday()) return
    const jobId = subjectId
      ? `lesson-absence-${studentId}-${subjectId}-${day}`
      : `absence-${studentId}-${day}`
    try {
      if (!absent) {
        const pending = await this.noticeQ.getJob(jobId)
        if (pending && (await pending.isDelayed())) await pending.remove()
        return
      }
      const job: AbsenceNoticeJob = { studentId, date: day, ...(subjectId ? { subjectId } : {}) }
      await this.noticeQ.add('absence', job, {
        jobId,
        delay: ABSENCE_NOTICE_DELAY_SECONDS * 1000,
        removeOnComplete: true,
      })
    } catch (e) {
      // без Redis отметка всё равно сохраняется; родитель просто не получит уведомление
      this.logger.warn(`Не удалось обновить уведомление об отсутствии: ${(e as Error).message}`)
    }
  }

  /**
   * Статистика по группе за период (raw SQL — быстрая агрегация одним запросом).
   * Только класс своей школы: сам SQL школу не фильтрует.
   */
  async groupStats(user: AuthUser, params: { groupId: string; from: string; to: string }) {
    const { id: groupId } = await this.groupOfOwnSchool(user, params.groupId)
    const fromDate = new Date(params.from)
    const toDate = new Date(params.to)
    const rows = await this.prisma.$queryRaw<
      Array<{ status: string; count: bigint }>
    >`
      SELECT status, COUNT(*)::bigint AS count
      FROM "Attendance"
      WHERE "groupId" = ${groupId}
        AND "date" BETWEEN ${fromDate} AND ${toDate}
      GROUP BY status
    `
    return rows.map((r) => ({ status: r.status, count: Number(r.count) }))
  }
}
