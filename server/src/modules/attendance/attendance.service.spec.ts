import { Test } from '@nestjs/testing'
import { getQueueToken } from '@nestjs/bullmq'
import { ForbiddenException, NotFoundException } from '@nestjs/common'

import { AttendanceService } from './attendance.service'
import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { RedisService } from '../../infrastructure/redis/redis.service'
import { QUEUE_ATTENDANCE_NOTICE } from '../../infrastructure/bullmq/bull.module'
import { createPrismaMock, PrismaMock } from '../../test-utils/prisma-mock'
import type { AuthUser } from '../../common/types/jwt-payload'

const adminK1: AuthUser = {
  sub: 'admin',
  email: 'admin@kg.tj',
  role: 'ADMIN',
  kindergartenId: 'k1',
  groupId: null,
  childId: null,
}

const teacherK1: AuthUser = {
  sub: 't',
  email: 't@kg.tj',
  role: 'TEACHER',
  kindergartenId: 'k1',
  groupId: 'g1',
  childId: null,
}

describe('AttendanceService', () => {
  let service: AttendanceService
  let prisma: PrismaMock
  let noticeQ: { add: jest.Mock; getJob: jest.Mock }

  beforeEach(async () => {
    prisma = createPrismaMock()
    noticeQ = { add: jest.fn().mockResolvedValue({}), getJob: jest.fn().mockResolvedValue(null) }
    const ref = await Test.createTestingModule({
      providers: [
        AttendanceService,
        { provide: PrismaService, useValue: prisma },
        { provide: RedisService, useValue: { delByPattern: jest.fn() } },
        { provide: getQueueToken(QUEUE_ATTENDANCE_NOTICE), useValue: noticeQ },
      ],
    }).compile()
    service = ref.get(AttendanceService)
    // teacherGroupIds() по умолчанию: учитель ведёт только g1
    prisma.user.findUnique.mockResolvedValue({ groupId: 'g1', teachingGroups: [] })
  })

  describe('listByDay', () => {
    it('TEACHER без классов — пустой массив', async () => {
      prisma.user.findUnique.mockResolvedValue({ groupId: null, teachingGroups: [] })
      const res = await service.listByDay(
        { ...teacherK1, groupId: null },
        { date: '2026-05-14' },
      )
      expect(res).toEqual([])
    })

    it('TEACHER: чужой класс игнорируется, фильтр по своим классам', async () => {
      prisma.attendance.findMany.mockResolvedValue([])
      await service.listByDay(teacherK1, {
        date: '2026-05-14',
        groupId: 'g999', // не его класс → игнорируется
      })

      expect(prisma.attendance.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ groupId: { in: ['g1'] } }),
        }),
      )
    })

    it('TEACHER с несколькими классами фильтрует по всем', async () => {
      prisma.user.findUnique.mockResolvedValue({
        groupId: 'g1',
        teachingGroups: [{ id: 'g2' }],
      })
      prisma.attendance.findMany.mockResolvedValue([])
      await service.listByDay(teacherK1, { date: '2026-05-14' })

      const arg = prisma.attendance.findMany.mock.calls[0][0]
      expect(arg.where.groupId.in).toEqual(expect.arrayContaining(['g1', 'g2']))
    })

    it('ADMIN фильтрует по садику через student', async () => {
      prisma.attendance.findMany.mockResolvedValue([])
      await service.listByDay(adminK1, { date: '2026-05-14' })

      expect(prisma.attendance.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            student: { kindergartenId: 'k1' },
          }),
        }),
      )
    })
  })

  describe('директор школы только смотрит', () => {
    const directorK1: AuthUser = { ...adminK1, sub: 'dir', role: 'SUPER_ADMIN' }

    it.each(['PRESENT', 'ABSENT', 'SICK', 'VACATION'] as const)(
      '403 на отметку %s: ничего не читаем, не пишем и родителей не беспокоим',
      async (status) => {
        await expect(
          service.mark(directorK1, { studentId: 's1', date: '2026-05-14', status }),
        ).rejects.toThrow(new ForbiddenException('Директор только просматривает посещаемость'))

        expect(prisma.student.findUnique).not.toHaveBeenCalled()
        expect(prisma.attendance.upsert).not.toHaveBeenCalled()
        expect(noticeQ.add).not.toHaveBeenCalled()
        expect(noticeQ.getJob).not.toHaveBeenCalled()
      },
    )

    it('журнал по всей своей школе директор читает', async () => {
      prisma.attendance.findMany.mockResolvedValue([])
      await service.listByDay(directorK1, { date: '2026-05-14', groupId: 'g999' })

      expect(prisma.attendance.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ groupId: 'g999', student: { kindergartenId: 'k1' } }),
        }),
      )
    })

    it.each([
      ['учитель класса', teacherK1],
      ['администратор школы', adminK1],
      ['владелец платформы (SUPER_ADMIN без школы)', { ...directorK1, kindergartenId: null }],
    ])('%s отмечает как раньше', async (_who, user) => {
      prisma.student.findUnique.mockResolvedValue({ id: 's1', groupId: 'g1', kindergartenId: 'k1' })
      prisma.attendance.upsert.mockResolvedValue({ id: 'a1' })

      await service.mark(user, { studentId: 's1', date: '2026-05-14', status: 'ABSENT' })

      expect(prisma.attendance.upsert).toHaveBeenCalled()
    })
  })

  describe('summary — сводка для главной и страниц классов', () => {
    const row = (groupId: string, date: string, status: string, count: number) => ({
      groupId,
      date: new Date(date),
      status,
      _count: { _all: count },
    })
    const period = { from: '2026-12-01', to: '2026-12-02' }

    it('складывает статусы по дню и классу: «присутствует» из всех отмеченных', async () => {
      prisma.attendance.groupBy.mockResolvedValue([
        row('g1', '2026-12-02', 'PRESENT', 3),
        row('g1', '2026-12-01', 'PRESENT', 18),
        row('g1', '2026-12-01', 'ABSENT', 1),
        row('g1', '2026-12-01', 'SICK', 1),
        row('g2', '2026-12-01', 'ABSENT', 2),
      ])
      const res = await service.summary(adminK1, period)
      expect(res).toEqual([
        { groupId: 'g1', date: '2026-12-01', present: 18, total: 20 },
        { groupId: 'g2', date: '2026-12-01', present: 0, total: 2 },
        { groupId: 'g1', date: '2026-12-02', present: 3, total: 3 },
      ])
    })

    it('без отметок — пустой список, а не придуманные числа', async () => {
      prisma.attendance.groupBy.mockResolvedValue([])
      await expect(service.summary(adminK1, period)).resolves.toEqual([])
    })

    it('администратор читает только свою школу', async () => {
      prisma.attendance.groupBy.mockResolvedValue([])
      await service.summary(adminK1, { ...period, groupId: 'g9' })
      expect(prisma.attendance.groupBy.mock.calls[0][0].where).toEqual({
        date: { gte: new Date('2026-12-01'), lte: new Date('2026-12-02') },
        groupId: 'g9',
        student: { kindergartenId: 'k1' },
      })
    })

    it('учитель без класса в запросе — только свои классы', async () => {
      prisma.attendance.groupBy.mockResolvedValue([])
      await service.summary(teacherK1, period)
      expect(prisma.attendance.groupBy.mock.calls[0][0].where).toEqual(
        expect.objectContaining({ groupId: { in: ['g1'] } }),
      )
    })

    it('учителю чужой класс — пусто, отметки не читаются', async () => {
      await expect(service.summary(teacherK1, { ...period, groupId: 'g999' })).resolves.toEqual([])
      expect(prisma.attendance.groupBy).not.toHaveBeenCalled()
    })
  })

  describe('listAbsences — пропуски класса для журнала', () => {
    const period = { groupId: 'g1', from: '2026-11-01', to: '2026-11-30' }

    beforeEach(() => {
      prisma.group.findUnique.mockResolvedValue({ id: 'g1', kindergartenId: 'k1' })
      prisma.attendance.findMany.mockResolvedValue([])
    })

    it('учитель своего класса: только этот класс, период, без «присутствует»', async () => {
      await service.listAbsences(teacherK1, period)

      expect(prisma.attendance.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            groupId: 'g1',
            date: { gte: new Date('2026-11-01'), lte: new Date('2026-11-30') },
            status: { not: 'PRESENT' },
          },
          select: { studentId: true, date: true, status: true },
        }),
      )
    })

    it('учителю чужой класс — 403, отметки не читаются', async () => {
      prisma.group.findUnique.mockResolvedValue({ id: 'g999', kindergartenId: 'k1' })
      await expect(service.listAbsences(teacherK1, { ...period, groupId: 'g999' })).rejects.toThrow(ForbiddenException)
      expect(prisma.attendance.findMany).not.toHaveBeenCalled()
    })

    it('класс другой школы — 403 даже администратору', async () => {
      prisma.group.findUnique.mockResolvedValue({ id: 'g1', kindergartenId: 'k2' })
      await expect(service.listAbsences(adminK1, period)).rejects.toThrow(ForbiddenException)
      expect(prisma.attendance.findMany).not.toHaveBeenCalled()
    })

    it('нет такого класса — 404', async () => {
      prisma.group.findUnique.mockResolvedValue(null)
      await expect(service.listAbsences(adminK1, period)).rejects.toThrow(NotFoundException)
    })

    it('администратор и директор читают класс своей школы', async () => {
      await service.listAbsences(adminK1, period)
      await service.listAbsences({ ...adminK1, role: 'SUPER_ADMIN' }, period)
      expect(prisma.attendance.findMany).toHaveBeenCalledTimes(2)
    })
  })

  describe('groupStats — числа посещаемости класса за период', () => {
    const period = { groupId: 'g1', from: '2026-11-01', to: '2026-11-30' }
    const directorK1: AuthUser = { ...adminK1, sub: 'dir', role: 'SUPER_ADMIN' }
    const owner: AuthUser = { ...directorK1, sub: 'owner', kindergartenId: null }

    beforeEach(() => {
      prisma.group.findUnique.mockResolvedValue({ id: 'g1', kindergartenId: 'k1' })
      prisma.$queryRaw.mockResolvedValue([
        { status: 'PRESENT', count: 18n },
        { status: 'ABSENT', count: 2n },
      ])
    })

    it.each([
      ['администратор своей школы', adminK1],
      ['директор своей школы', directorK1],
      ['владелец платформы (без школы)', owner],
    ])('%s получает числа', async (_who, user) => {
      await expect(service.groupStats(user, period)).resolves.toEqual([
        { status: 'PRESENT', count: 18 },
        { status: 'ABSENT', count: 2 },
      ])
    })

    it('в SQL уходят только проверенный класс и период', async () => {
      await service.groupStats(adminK1, period)

      expect(prisma.group.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'g1' } }),
      )
      expect(prisma.$queryRaw.mock.calls[0].slice(1)).toEqual([
        'g1',
        new Date('2026-11-01'),
        new Date('2026-11-30'),
      ])
    })

    it.each([
      ['администратору', adminK1],
      ['директору', directorK1],
    ])('%s другой школы — 403, числа не читаются', async (_who, user) => {
      prisma.group.findUnique.mockResolvedValue({ id: 'g1', kindergartenId: 'k2' })

      await expect(service.groupStats(user, period)).rejects.toThrow(
        new ForbiddenException('Класс из другой школы'),
      )
      expect(prisma.$queryRaw).not.toHaveBeenCalled()
    })

    it('нет такого класса — 404, числа не читаются', async () => {
      prisma.group.findUnique.mockResolvedValue(null)

      await expect(service.groupStats(adminK1, period)).rejects.toThrow(NotFoundException)
      expect(prisma.$queryRaw).not.toHaveBeenCalled()
    })
  })

  describe('mark', () => {
    const dto = {
      studentId: 's1',
      date: '2026-05-14',
      status: 'PRESENT' as const,
    }

    it('404 если ученик не найден', async () => {
      prisma.student.findUnique.mockResolvedValue(null)
      await expect(service.mark(adminK1, dto)).rejects.toThrow(
        NotFoundException,
      )
    })

    it('403 если ученик из другого садика', async () => {
      prisma.student.findUnique.mockResolvedValue({
        id: 's1',
        groupId: 'g1',
        kindergartenId: 'k2',
      })
      await expect(service.mark(adminK1, dto)).rejects.toThrow(
        ForbiddenException,
      )
    })

    it('403 TEACHER не может отметить ребёнка чужой группы', async () => {
      prisma.student.findUnique.mockResolvedValue({
        id: 's1',
        groupId: 'g999',
        kindergartenId: 'k1',
      })
      await expect(service.mark(teacherK1, dto)).rejects.toThrow(
        ForbiddenException,
      )
    })

    it('успешно делает upsert', async () => {
      prisma.student.findUnique.mockResolvedValue({
        id: 's1',
        groupId: 'g1',
        kindergartenId: 'k1',
      })
      prisma.attendance.upsert.mockResolvedValue({
        id: 'a1',
        status: 'PRESENT',
      })

      const res = await service.mark(teacherK1, dto)
      expect(res.status).toBe('PRESENT')
      expect(prisma.attendance.upsert).toHaveBeenCalled()
    })

    it('сохраняет markedById = текущий пользователь', async () => {
      prisma.student.findUnique.mockResolvedValue({
        id: 's1',
        groupId: 'g1',
        kindergartenId: 'k1',
      })
      prisma.attendance.upsert.mockResolvedValue({})

      await service.mark(teacherK1, dto)

      expect(prisma.attendance.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ markedById: 't' }),
          update: expect.objectContaining({ markedById: 't' }),
        }),
      )
    })

    describe('уведомление родителям об отсутствии', () => {
      const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Dushanbe',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date())

      beforeEach(() => {
        prisma.student.findUnique.mockResolvedValue({
          id: 's1',
          groupId: 'g1',
          kindergartenId: 'k1',
        })
        prisma.attendance.upsert.mockResolvedValue({ id: 'a1' })
      })

      it('ABSENT сегодня → задание с задержкой и ключом «ученик + день»', async () => {
        await service.mark(teacherK1, { ...dto, date: today, status: 'ABSENT' })

        expect(noticeQ.add).toHaveBeenCalledWith(
          'absence',
          { studentId: 's1', date: today },
          expect.objectContaining({
            jobId: `absence-s1-${today}`,
            delay: expect.any(Number),
            // завершённое задание не должно навсегда занимать jobId: иначе «Нет» после исправления «Есть» не уведомит
            removeOnComplete: true,
          }),
        )
        expect(noticeQ.add.mock.calls[0][2].delay).toBeGreaterThan(0)
      })

      it.each(['PRESENT', 'SICK', 'VACATION'] as const)(
        '%s — родителей не беспокоим, новое задание не ставится',
        async (status) => {
          await service.mark(teacherK1, { ...dto, date: today, status })
          expect(noticeQ.add).not.toHaveBeenCalled()
        },
      )

      it('исправили «Нет» на «Есть» до отправки — ожидающее уведомление снимается', async () => {
        const pending = { isDelayed: jest.fn().mockResolvedValue(true), remove: jest.fn().mockResolvedValue(undefined) }
        noticeQ.getJob.mockResolvedValue(pending)

        await service.mark(teacherK1, { ...dto, date: today, status: 'PRESENT' })

        expect(noticeQ.getJob).toHaveBeenCalledWith(`absence-s1-${today}`)
        expect(pending.remove).toHaveBeenCalledTimes(1)
      })

      it('задание уже выполняется или выполнено — не трогаем', async () => {
        const running = { isDelayed: jest.fn().mockResolvedValue(false), remove: jest.fn() }
        noticeQ.getJob.mockResolvedValue(running)

        await service.mark(teacherK1, { ...dto, date: today, status: 'PRESENT' })

        expect(running.remove).not.toHaveBeenCalled()
      })

      it('ABSENT за прошлый день (правка журнала) — не уведомляем', async () => {
        await service.mark(teacherK1, { ...dto, date: '2020-01-10', status: 'ABSENT' })
        expect(noticeQ.add).not.toHaveBeenCalled()
      })

      it('сбой очереди (нет Redis) не ломает отметку', async () => {
        noticeQ.add.mockRejectedValue(new Error('redis down'))
        await expect(
          service.mark(teacherK1, { ...dto, date: today, status: 'ABSENT' }),
        ).resolves.toBeDefined()
        expect(prisma.attendance.upsert).toHaveBeenCalled()
      })
    })
  })

  describe('«не был на уроке»', () => {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dushanbe',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
    const dto = { studentId: 's1', subjectId: 'math', date: '2026-12-08', absent: true }
    const mark = { studentId: 's1', subjectId: 'math', date: new Date('2026-12-08') }

    beforeEach(() => {
      prisma.student.findUnique.mockResolvedValue({ id: 's1', groupId: 'g1', kindergartenId: 'k1' })
      prisma.subject.findUnique.mockResolvedValue({ kindergartenId: 'k1' })
      prisma.subject.findFirst.mockResolvedValue({ id: 'math' })
    })

    it('пишется отдельно: отметка всего дня не трогается', async () => {
      await service.markLesson(teacherK1, dto)

      expect(prisma.lessonAbsence.upsert).toHaveBeenCalledWith({
        where: { studentId_subjectId_date: mark },
        create: { ...mark, groupId: 'g1', markedById: 't' },
        update: { markedById: 't' },
      })
      expect(prisma.attendance.upsert).not.toHaveBeenCalled()
    })

    it('снять отметку — удаляется только этот урок', async () => {
      await service.markLesson(teacherK1, { ...dto, absent: false })
      expect(prisma.lessonAbsence.deleteMany).toHaveBeenCalledWith({ where: mark })
      expect(prisma.lessonAbsence.upsert).not.toHaveBeenCalled()
    })

    it.each([
      ['предмет учителю не выдан', () => prisma.subject.findFirst.mockResolvedValue(null)],
      ['предмет другой школы', () => prisma.subject.findUnique.mockResolvedValue({ kindergartenId: 'k2' })],
      ['ученик чужого класса', () => prisma.student.findUnique.mockResolvedValue({ id: 's1', groupId: 'g9', kindergartenId: 'k1' })],
    ])('%s — 403, ничего не пишется', async (_name, arrange) => {
      arrange()
      await expect(service.markLesson(teacherK1, dto)).rejects.toThrow(ForbiddenException)
      expect(prisma.lessonAbsence.upsert).not.toHaveBeenCalled()
    })

    it('директор только смотрит', async () => {
      await expect(service.markLesson({ ...adminK1, role: 'SUPER_ADMIN' }, dto)).rejects.toThrow(ForbiddenException)
      expect(prisma.lessonAbsence.upsert).not.toHaveBeenCalled()
    })

    it('сегодня — уведомление с названием урока в задании, за прошлый день — нет', async () => {
      await service.markLesson(teacherK1, { ...dto, date: '2020-01-10' })
      expect(noticeQ.add).not.toHaveBeenCalled()

      await service.markLesson(teacherK1, { ...dto, date: today })
      expect(noticeQ.add).toHaveBeenCalledWith(
        'absence',
        { studentId: 's1', date: today, subjectId: 'math' },
        expect.objectContaining({ jobId: `lesson-absence-s1-math-${today}` }),
      )
    })

    describe('в журнале предмета', () => {
      const period = { groupId: 'g1', from: '2026-12-01', to: '2026-12-31' }
      const day = (d: string) => new Date(d)

      beforeEach(() => {
        prisma.group.findUnique.mockResolvedValue({ id: 'g1', kindergartenId: 'k1' })
        prisma.attendance.findMany.mockResolvedValue([{ studentId: 's1', date: day('2026-12-02'), status: 'SICK' }])
        prisma.lessonAbsence.findMany.mockResolvedValue([
          { studentId: 's1', date: day('2026-12-02') },
          { studentId: 's2', date: day('2026-12-03') },
        ])
      })

      it('без предмета ответ прежний: старое приложение не увидит пропуск урока', async () => {
        expect(await service.listAbsences(teacherK1, period)).toHaveLength(1)
        expect(prisma.lessonAbsence.findMany).not.toHaveBeenCalled()
      })

      it('с предметом добавляются уроки; отметка всего дня главнее', async () => {
        expect(await service.listAbsences(teacherK1, { ...period, subjectId: 'math' })).toEqual([
          { studentId: 's1', date: day('2026-12-02'), status: 'SICK' },
          { studentId: 's2', date: day('2026-12-03'), status: 'ABSENT', lesson: true },
        ])
        expect(prisma.lessonAbsence.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: expect.objectContaining({ groupId: 'g1', subjectId: 'math' }) }),
        )
      })

      it('чужой предмет учителю не показываем', async () => {
        prisma.subject.findFirst.mockResolvedValue(null)
        expect(await service.listAbsences(teacherK1, { ...period, subjectId: 'math' })).toHaveLength(1)
        expect(prisma.lessonAbsence.findMany).not.toHaveBeenCalled()
      })
    })
  })
})
