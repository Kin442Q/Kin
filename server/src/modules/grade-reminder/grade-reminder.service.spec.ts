/// <reference types="jest" />
import type { ConfigService } from '@nestjs/config'
import type { Job, Queue } from 'bullmq'

import type { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { createPrismaMock, PrismaMock } from '../../test-utils/prisma-mock'
import { PushService } from '../push/push.service'
import {
  GRADE_FOLLOWUP_SCHEDULER_ID,
  GRADE_REMINDER_SCHEDULER_ID,
  GradeReminderProcessor,
  GradeReminderScheduler,
} from './grade-reminder.job'
import { GradeReminderService } from './grade-reminder.service'

/** Четверг 3 декабря 2026, время по Душанбе. */
const at = (time: string) => new Date(`2026-12-03T${time}:00+05:00`)
const THURSDAY = at('08:30')
const SUNDAY = new Date('2026-12-06T08:30:00+05:00')

const teacher = (id: string, patch: { kindergartenId?: string; groupId?: string | null; groups?: string[] } = {}) => ({
  id,
  kindergartenId: patch.kindergartenId ?? 'k1',
  groupId: patch.groupId ?? null,
  teachingGroups: (patch.groups ?? []).map((g) => ({ id: g })),
})

const lesson = (teacherId: string | null, dayOfWeek: number, endTime = '12:00', groupId = 'g1') => ({
  groupId,
  teacherId,
  dayOfWeek,
  endTime,
})

const token = (id: string) => `ExponentPushToken[${id}]`

describe('напоминания учителям поставить оценки', () => {
  let prisma: PrismaMock
  let push: PushService
  /** Что ушло бы в Expo: настоящих push нет, fetch подменён. */
  let delivered: Array<{ to: string; title: string; body: string; data?: Record<string, unknown> }>
  /** «Таблица» оповещений с первичным ключом: повторный id не вставляется, как в базе. */
  let notifications: Map<string, { userId: string }>

  const service = (time?: string, env: { followupDelay?: string; noScheduleTime?: string } = {}) => {
    const values: Record<string, string | undefined> = {
      'reminders.gradeTime': time,
      'reminders.followupDelay': env.followupDelay,
      'reminders.noScheduleTime': env.noScheduleTime,
    }
    return new GradeReminderService(
      prisma as unknown as PrismaService,
      push,
      { get: (key: string) => values[key] } as unknown as ConfigService,
    )
  }

  const teachersAre = (...list: ReturnType<typeof teacher>[]) =>
    prisma.user.findMany.mockImplementation(async (args: any) => {
      // первый вид запроса — выбор учителей, второй (в PushService) — их токены
      if (args.where.role === 'TEACHER') return list
      return args.where.id.in.map((id: string) => ({ id, expoPushToken: token(id) }))
    })

  /** Всё, чем учитель может «отметиться» за день: модель и поле автора. */
  const ACTIVITY = [
    ['оценка', 'grade', 'authorId'],
    ['посещаемость', 'attendance', 'markedById'],
    ['домашнее задание', 'homework', 'authorId'],
    ['проверка домашнего задания', 'homeworkSubmission', 'markedById'],
    ['итоговая оценка', 'termGrade', 'setById'],
    ['дневник класса', 'diaryEntry', 'authorId'],
    ['заметка об ученике', 'kidNote', 'authorId'],
    ['материал к уроку', 'lessonMaterial', 'authorId'],
    ['«не был на уроке»', 'lessonAbsence', 'markedById'],
  ] as const

  beforeEach(() => {
    prisma = createPrismaMock()
    push = new PushService(prisma as unknown as PrismaService)
    delivered = []
    notifications = new Map()

    jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
      const batch = JSON.parse(String(init?.body))
      delivered.push(...batch)
      return new Response(JSON.stringify({ data: batch.map(() => ({ status: 'ok' })) }), { status: 200 })
    })

    teachersAre(teacher('t1'), teacher('t2'))
    prisma.term.findMany.mockResolvedValue([])
    prisma.kindergartenFeature.findMany.mockResolvedValue([])
    prisma.scheduleItem.findMany.mockResolvedValue([])
    for (const [, model] of ACTIVITY) prisma[model].findMany.mockResolvedValue([])
    prisma.notification.findMany.mockImplementation(async ({ where }: any) =>
      where.id.in.flatMap((id: string) => (notifications.has(id) ? [{ userId: notifications.get(id)!.userId }] : [])),
    )
    prisma.notification.createManyAndReturn.mockImplementation(async ({ data, skipDuplicates }: any) => {
      expect(skipDuplicates).toBe(true)
      const fresh = data.filter((row: any) => !notifications.has(row.id))
      fresh.forEach((row: any) => notifications.set(row.id, row))
      return fresh.map((row: any) => ({ userId: row.userId }))
    })
  })

  afterEach(() => jest.restoreAllMocks())

  const recipients = () => delivered.map((m) => m.to).sort()

  describe('утреннее', () => {
    it('получают учителя: запись в «Оповещения» и push с двумя языками и переходом в журнал', async () => {
      const result = await service().run(THURSDAY)

      expect(result).toMatchObject({ date: '2026-12-03', notified: 2, alreadySent: 0, holiday: 0, noLessons: 0 })
      expect(recipients()).toEqual([token('t1'), token('t2')])
      expect(delivered[0]).toMatchObject({
        title: 'Баҳоҳо · Оценки',
        data: { kind: 'grade-reminder', date: '2026-12-03' },
      })
      expect(delivered[0].body).toContain('Не забудьте поставить оценки')
      expect(delivered[0].body).toContain('фаромӯш накунед')
      expect([...notifications.keys()]).toEqual(['grade-reminder:2026-12-03:t1', 'grade-reminder:2026-12-03:t2'])
    })

    it('берёт только активных учителей активных не демо школ с включённым журналом', async () => {
      await service().run(THURSDAY)

      expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({
        role: 'TEACHER',
        isActive: true,
        kindergarten: {
          isActive: true,
          isDemo: false,
          type: 'SCHOOL',
          features: { none: { key: 'grades', enabled: false } },
        },
      })
    })

    it('второй запуск в тот же день (перезапуск, второй экземпляр) никому не шлёт повторно', async () => {
      await service().run(THURSDAY)
      delivered = []

      const again = await service().run(at('09:00'))

      expect(again).toMatchObject({ notified: 0, alreadySent: 2 })
      expect(delivered).toEqual([])
    })

    it('два экземпляра одновременно: каждый учитель получает ровно один push', async () => {
      const [a, b] = await Promise.all([service().run(THURSDAY), service().run(THURSDAY)])

      expect(a.notified + b.notified).toBe(2)
      expect(recipients()).toEqual([token('t1'), token('t2')])
    })

    it('на следующий день напоминает снова', async () => {
      await service().run(THURSDAY)
      delivered = []

      await service().run(new Date('2026-12-04T08:30:00+05:00'))

      expect(recipients()).toEqual([token('t1'), token('t2')])
    })

    it.each([
      ['в воскресенье', SUNDAY, undefined, 'sunday'],
      ['когда выключено (off)', THURSDAY, 'off', 'disabled'],
      ['вечером, если задание пролежало весь день', at('20:00'), undefined, 'not-send-time'],
      ['до времени отправки (вчерашнее задание)', at('06:00'), undefined, 'not-send-time'],
    ])('не отправляет %s', async (_name, now, time, reason) => {
      const result = await service(time).run(now)

      expect(result.skipped).toBe(reason)
      expect(delivered).toEqual([])
      expect(prisma.user.findMany).not.toHaveBeenCalled()
    })

    it('время меняется настройкой', async () => {
      const result = await service('18:00').run(at('18:00'))
      expect(result.notified).toBe(2)
    })

    it('на каникулах своей школы не получает, учитель другой школы получает', async () => {
      teachersAre(teacher('t1'), teacher('t2', { kindergartenId: 'k2' }))
      prisma.term.findMany.mockResolvedValue([
        { kindergartenId: 'k1', startDate: new Date('2026-09-01'), endDate: new Date('2026-10-31') },
      ])

      const result = await service().run(THURSDAY)

      expect(result).toMatchObject({ notified: 1, holiday: 1 })
      expect(recipients()).toEqual([token('t2')])
    })

    it('в день без уроков по расписанию не получает', async () => {
      prisma.scheduleItem.findMany.mockResolvedValue([lesson('t1', 4), lesson('t2', 1)])

      const result = await service().run(THURSDAY)

      expect(result).toMatchObject({ notified: 1, noLessons: 1 })
      expect(recipients()).toEqual([token('t1')])
    })

    it('раздел «Расписание» выключен — старое расписание не мешает', async () => {
      prisma.scheduleItem.findMany.mockResolvedValue([lesson('t2', 1)])
      prisma.kindergartenFeature.findMany.mockResolvedValue([{ kindergartenId: 'k1' }])

      const result = await service().run(THURSDAY)

      expect(result).toMatchObject({ notified: 2, noLessons: 0 })
    })

    it('без зарегистрированного телефона — только запись в «Оповещения»', async () => {
      prisma.user.findMany.mockImplementation(async (args: any) => {
        if (args.where.role === 'TEACHER') return [teacher('t1')]
        return [{ id: 't1', expoPushToken: null }]
      })

      const result = await service().run(THURSDAY)

      expect(result.notified).toBe(1)
      expect(notifications.size).toBe(1)
      expect(delivered).toEqual([])
    })

    it('если запись в базу не удалась, push не уходит (иначе повтор прислал бы второй)', async () => {
      prisma.notification.createManyAndReturn.mockRejectedValue(new Error('db down'))

      await expect(service().run(THURSDAY)).rejects.toThrow('db down')
      expect(delivered).toEqual([])
    })
  })

  describe('после уроков — тем, кто ничего не отметил', () => {
    /** У t1 уроки до 12:00, у t2 — вторая смена, до 17:30. */
    beforeEach(() => prisma.scheduleItem.findMany.mockResolvedValue([lesson('t1', 4, '12:00'), lesson('t2', 4, '17:30')]))

    it('через 15 минут после последнего урока каждого', async () => {
      expect((await service().runFollowup(at('12:10'))).notified).toBe(0)

      expect((await service().runFollowup(at('12:15'))).notified).toBe(1)
      expect(recipients()).toEqual([token('t1')])
      expect(delivered[0].body).toContain('Сегодня вы ещё ничего не отметили')
      expect(delivered[0].body).toContain('қайд накардаед')
      expect(delivered[0].data).toEqual({ kind: 'grade-reminder', date: '2026-12-03' })

      delivered = []
      expect((await service().runFollowup(at('17:45'))).notified).toBe(1)
      expect(recipients()).toEqual([token('t2')])
    })

    it('берётся конец последнего урока, а не первого', async () => {
      prisma.scheduleItem.findMany.mockResolvedValue([lesson('t1', 4, '09:00'), lesson('t1', 4, '13:40')])
      teachersAre(teacher('t1'))

      expect((await service().runFollowup(at('09:15'))).notified).toBe(0)
      expect((await service().runFollowup(at('13:55'))).notified).toBe(1)
    })

    it('задержка меняется настройкой', async () => {
      const slow = service(undefined, { followupDelay: '45' })

      expect((await slow.runFollowup(at('12:30'))).notified).toBe(0)
      expect((await slow.runFollowup(at('12:45'))).notified).toBe(1)
    })

    it('позже часа после срока уже не отправляет', async () => {
      expect((await service().runFollowup(at('13:20'))).notified).toBe(0)
      expect(delivered).toEqual([])
    })

    it.each(ACTIVITY)('не получает тот, у кого сегодня есть: %s', async (_name, model, field) => {
      prisma[model].findMany.mockResolvedValue([{ [field]: 't1' }])

      const result = await service().runFollowup(at('12:15'))

      expect(result.notified).toBe(0)
      expect(delivered).toEqual([])
    })

    it('«сегодня» — с полуночи по Душанбе', async () => {
      await service().runFollowup(at('12:15'))

      const since = new Date('2026-12-02T19:00:00.000Z')
      expect(prisma.grade.findMany.mock.calls[0][0].where).toEqual({ authorId: { in: ['t1'] }, createdAt: { gte: since } })
      expect(prisma.attendance.findMany.mock.calls[0][0].where).toEqual({
        markedById: { in: ['t1'] },
        updatedAt: { gte: since },
      })
    })

    it('один раз в день, даже когда проверка идёт каждые 5 минут и на двух серверах', async () => {
      await Promise.all([service().runFollowup(at('12:15')), service().runFollowup(at('12:15'))])
      await service().runFollowup(at('12:20'))
      await service().runFollowup(at('13:00'))

      expect(recipients()).toEqual([token('t1')])
    })

    it('утреннее напоминание не заменяет второе', async () => {
      await service().run(THURSDAY)
      delivered = []

      await service().runFollowup(at('12:15'))

      expect(recipients()).toEqual([token('t1')])
      expect([...notifications.keys()]).toContain('grade-followup:2026-12-03:t1')
    })

    it('расписания нет — в 15:00; настройка off — таким не шлём', async () => {
      prisma.scheduleItem.findMany.mockResolvedValue([])

      expect((await service(undefined, { noScheduleTime: 'off' }).runFollowup(at('15:00'))).notified).toBe(0)
      expect((await service().runFollowup(at('14:55'))).notified).toBe(0)
      expect((await service().runFollowup(at('15:00'))).notified).toBe(2)
    })

    it('в день без уроков и на каникулах не отправляет', async () => {
      prisma.scheduleItem.findMany.mockResolvedValue([lesson('t1', 1), lesson('t2', 2)])
      expect((await service().runFollowup(at('15:00'))).notified).toBe(0)

      prisma.scheduleItem.findMany.mockResolvedValue([])
      prisma.term.findMany.mockResolvedValue([
        { kindergartenId: 'k1', startDate: new Date('2026-09-01'), endDate: new Date('2026-10-31') },
      ])
      expect((await service().runFollowup(at('15:00'))).notified).toBe(0)
    })

    it('в воскресенье и при off не отправляет', async () => {
      expect((await service().runFollowup(new Date('2026-12-06T15:00:00+05:00'))).skipped).toBe('sunday')
      expect((await service(undefined, { followupDelay: 'off' }).runFollowup(at('12:15'))).skipped).toBe('disabled')
      expect(delivered).toEqual([])
    })
  })

  describe('суббота: у 5–11 классов уроки есть, у 1–4 нет', () => {
    const saturday = (time: string) => new Date(`2026-12-05T${time}:00+05:00`)

    beforeEach(() => {
      teachersAre(
        teacher('primary', { groupId: 'g3' }),
        teacher('upper', { groups: ['g7'] }),
        teacher('both', { groups: ['g3', 'g7'] }),
        teacher('no-schedule', { groupId: 'g2' }),
      )
      prisma.scheduleItem.findMany.mockResolvedValue([
        // 3 класс: пн–пт
        ...[1, 2, 3, 4, 5].map((day) => lesson('primary', day, '11:30', 'g3')),
        // 7 класс: пн–сб
        ...[1, 2, 3, 4, 5, 6].map((day) => lesson('upper', day, '13:00', 'g7')),
        lesson('both', 6, '12:00', 'g7'),
      ])
    })

    it('утром получают только те, у кого в субботу есть урок', async () => {
      const result = await service().run(saturday('08:30'))

      expect(recipients()).toEqual([token('both'), token('upper')])
      expect(result).toMatchObject({ notified: 2, noLessons: 2 })
    })

    it('после уроков — тоже только они; без расписания в субботу не шлём и в 15:00', async () => {
      await service().runFollowup(saturday('12:15'))
      await service().runFollowup(saturday('13:15'))
      await service().runFollowup(saturday('15:00'))

      expect(recipients()).toEqual([token('both'), token('upper')])
    })

    it('в пятницу получают те, у кого сегодня урок, и тот, про кого расписания нет', async () => {
      const result = await service().run(new Date('2026-12-04T08:30:00+05:00'))

      expect(result.noLessons).toBe(1)
      expect(recipients()).toEqual([token('no-schedule'), token('primary'), token('upper')])
    })
  })

  describe('задания в очереди', () => {
    const queue = () => ({ upsertJobScheduler: jest.fn(), removeJobScheduler: jest.fn() })
    const boot = (q: ReturnType<typeof queue>, s = service()) =>
      new GradeReminderScheduler(q as unknown as Queue, s).onApplicationBootstrap()

    it('два расписания по Душанбе, оба без воскресенья', async () => {
      const q = queue()
      await boot(q)

      expect(q.upsertJobScheduler.mock.calls).toEqual([
        [GRADE_REMINDER_SCHEDULER_ID, { pattern: '30 8 * * 1-6', tz: 'Asia/Dushanbe' }, { name: 'daily' }],
        [GRADE_FOLLOWUP_SCHEDULER_ID, { pattern: '*/5 7-21 * * 1-6', tz: 'Asia/Dushanbe' }, { name: 'followup' }],
      ])
    })

    it('off убирает своё расписание из очереди, второе остаётся', async () => {
      const q = queue()
      await boot(q, service('off'))
      expect(q.removeJobScheduler.mock.calls).toEqual([[GRADE_REMINDER_SCHEDULER_ID]])
      expect(q.upsertJobScheduler).toHaveBeenCalledTimes(1)

      const other = queue()
      await boot(other, service(undefined, { followupDelay: 'off' }))
      expect(other.removeJobScheduler.mock.calls).toEqual([[GRADE_FOLLOWUP_SCHEDULER_ID]])
      expect(other.upsertJobScheduler).toHaveBeenCalledTimes(1)
    })

    it('Redis недоступен — сервер всё равно запускается', async () => {
      const q = queue()
      q.upsertJobScheduler.mockRejectedValue(new Error('no redis'))

      await expect(boot(q)).resolves.toBeUndefined()
    })

    it('воркер различает задания по имени', async () => {
      const s = service()
      const morning = jest.spyOn(s, 'run').mockResolvedValue({} as never)
      const followup = jest.spyOn(s, 'runFollowup').mockResolvedValue({} as never)
      const worker = new GradeReminderProcessor(s)

      await worker.process({ name: 'daily' } as Job)
      await worker.process({ name: 'followup' } as Job)

      expect(morning).toHaveBeenCalledTimes(1)
      expect(followup).toHaveBeenCalledTimes(1)
    })
  })
})
