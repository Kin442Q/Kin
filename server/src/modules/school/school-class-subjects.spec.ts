import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common'

import { SchoolService } from './school.module'
import { createPrismaMock, PrismaMock } from '../../test-utils/prisma-mock'
import type { AuthUser } from '../../common/types/jwt-payload'

const teacher: AuthUser = {
  sub: 'teacher1',
  email: 't@school.tj',
  role: 'TEACHER',
  kindergartenId: 'kA',
  groupId: null,
  childId: null,
}
const admin: AuthUser = { ...teacher, sub: 'admin1', role: 'ADMIN' }

/**
 * Класс 5Б (g1) школы kA. Учитель ведёт g1 и g2; ему выданы Химия и Биология.
 * В расписании 5Б — Химия и Математика, в ДЗ — Литература, оценки есть по Истории.
 */
function setup(opts?: { lessons?: string[]; homework?: string[]; grades?: string[]; termGrades?: string[] }) {
  const prisma: PrismaMock = createPrismaMock()
  const push = { sendToStudentParents: jest.fn(), sendToGroupParents: jest.fn() }
  const service = new SchoolService(prisma as never, push as never)
  const rows = (ids: string[] | undefined, fallback: string[]) =>
    (ids ?? fallback).map((subjectId) => ({ subjectId }))

  prisma.group.findUnique.mockResolvedValue({ id: 'g1', kindergartenId: 'kA' })
  prisma.user.findUnique.mockResolvedValue({ groupId: null, teachingGroups: [{ id: 'g1' }, { id: 'g2' }] })
  prisma.scheduleItem.groupBy.mockResolvedValue(rows(opts?.lessons, ['chem', 'math']))
  prisma.homework.groupBy.mockResolvedValue(rows(opts?.homework, ['lit']))
  prisma.grade.groupBy.mockResolvedValue(rows(opts?.grades, ['hist']))
  prisma.termGrade.groupBy.mockResolvedValue(rows(opts?.termGrades, []))
  // Что вернёт запрос предметов: проверяем условие, а не саму базу.
  prisma.subject.findMany.mockImplementation(async (args: { where: { id?: { in: string[] } } }) =>
    (args.where.id?.in ?? []).map((id) => ({ id, name: id, color: '#000' })),
  )
  return { prisma, service }
}

const idsOf = (list: { id: string }[]) => list.map((s) => s.id).sort()

describe('SchoolService.listSubjects — предметы класса', () => {
  it('без класса — как раньше, все предметы школы, ничего лишнего не запрашивается', async () => {
    const { prisma, service } = setup()
    prisma.subject.findMany.mockResolvedValue([])
    await service.listSubjects(admin)
    expect(prisma.subject.findMany.mock.calls[0][0].where).toEqual({ kindergartenId: 'kA' })
    expect(prisma.group.findUnique).not.toHaveBeenCalled()
    expect(prisma.scheduleItem.groupBy).not.toHaveBeenCalled()
  })

  it('директор: расписание + ДЗ + оценки класса, чужих предметов школы нет', async () => {
    const { prisma, service } = setup()
    const list = await service.listSubjects(admin, 'g1')
    expect(idsOf(list)).toEqual(['chem', 'hist', 'lit', 'math'])
    // запрос предметов ограничен своей школой и найденными id
    const where = prisma.subject.findMany.mock.calls[0][0].where
    expect(where.kindergartenId).toBe('kA')
    expect(where.teachers).toBeUndefined()
    expect(where.id.in.sort()).toEqual(['chem', 'hist', 'lit', 'math'])
  })

  it('источники смотрят именно на выбранный класс', async () => {
    const { prisma, service } = setup()
    await service.listSubjects(admin, 'g1')
    expect(prisma.scheduleItem.groupBy.mock.calls[0][0].where).toEqual({ groupId: 'g1', subjectId: { not: null } })
    expect(prisma.homework.groupBy.mock.calls[0][0].where).toEqual({ groupId: 'g1' })
    expect(prisma.grade.groupBy.mock.calls[0][0].where).toEqual({ student: { groupId: 'g1' } })
    expect(prisma.termGrade.groupBy.mock.calls[0][0].where).toEqual({ student: { groupId: 'g1' } })
  })

  it('один предмет из нескольких источников попадает в список один раз; итоговые оценки тоже считаются', async () => {
    const { service } = setup({ lessons: ['math', 'math'], homework: ['math'], grades: ['math'], termGrades: ['art'] })
    const list = await service.listSubjects(admin, 'g1')
    expect(idsOf(list)).toEqual(['art', 'math'])
  })

  it('предмет только со старыми оценками не пропадает', async () => {
    const { service } = setup({ lessons: [], homework: [], grades: ['hist'] })
    expect(idsOf(await service.listSubjects(admin, 'g1'))).toEqual(['hist'])
  })

  it('учитель: только пересечение «предметы класса» и «выданные ему»', async () => {
    const { prisma, service } = setup()
    // В базе выданы Химия и Биология; в классе Биологии нет
    prisma.subject.findMany.mockImplementation(async (args: { where: { teachers?: unknown; id?: { in: string[] } } }) => {
      const own = ['chem', 'bio']
      expect(args.where.teachers).toEqual({ some: { id: 'teacher1' } })
      return (args.where.id?.in ?? []).filter((id) => own.includes(id)).map((id) => ({ id, name: id, color: '#000' }))
    })
    expect(idsOf(await service.listSubjects(teacher, 'g1'))).toEqual(['chem'])
  })

  it('учитель: у класса нет его предметов — пустой список, без догадок', async () => {
    const { prisma, service } = setup({ lessons: ['math'], homework: [], grades: [] })
    prisma.subject.findMany.mockResolvedValue([])
    expect(await service.listSubjects(teacher, 'g1')).toEqual([])
  })

  it('чужой класс учителя — 403, ни расписание, ни оценки не читаются', async () => {
    const { prisma, service } = setup()
    prisma.group.findUnique.mockResolvedValue({ id: 'g9', kindergartenId: 'kA' })
    await expect(service.listSubjects(teacher, 'g9')).rejects.toThrow(ForbiddenException)
    expect(prisma.scheduleItem.groupBy).not.toHaveBeenCalled()
    expect(prisma.grade.groupBy).not.toHaveBeenCalled()
    expect(prisma.subject.findMany).not.toHaveBeenCalled()
  })

  it('класс другой школы — 403 и для директора, и для учителя', async () => {
    for (const who of [admin, teacher]) {
      const { prisma, service } = setup()
      prisma.group.findUnique.mockResolvedValue({ id: 'g1', kindergartenId: 'kOther' })
      await expect(service.listSubjects(who, 'g1')).rejects.toThrow('Класс из другой школы')
      expect(prisma.scheduleItem.groupBy).not.toHaveBeenCalled()
      expect(prisma.subject.findMany).not.toHaveBeenCalled()
    }
  })

  it('несуществующий класс — 404', async () => {
    const { prisma, service } = setup()
    prisma.group.findUnique.mockResolvedValue(null)
    await expect(service.listSubjects(admin, 'nope')).rejects.toThrow(NotFoundException)
  })

  it('groupId не строкой (?groupId=a&groupId=b) — 400, а не ошибка базы', async () => {
    const { prisma, service } = setup()
    await expect(service.listSubjects(admin, ['a', 'b'] as never)).rejects.toThrow(BadRequestException)
    expect(prisma.group.findUnique).not.toHaveBeenCalled()
  })

  describe('класс, о котором в системе пока ничего нет', () => {
    it('берём предметы учителей, которым открыт этот класс, в пределах своей школы', async () => {
      const { prisma, service } = setup({ lessons: [], homework: [], grades: [], termGrades: [] })
      prisma.user.findMany.mockResolvedValue([
        { teachingSubjects: [{ id: 'chem' }, { id: 'bio' }] },
        { teachingSubjects: [{ id: 'chem' }] },
      ])
      expect(idsOf(await service.listSubjects(admin, 'g1'))).toEqual(['bio', 'chem'])
      expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({
        kindergartenId: 'kA',
        role: 'TEACHER',
        OR: [{ groupId: 'g1' }, { teachingGroups: { some: { id: 'g1' } } }],
      })
    })

    it('и такого учителя нет — пустой список, запрос предметов не делается', async () => {
      const { prisma, service } = setup({ lessons: [], homework: [], grades: [], termGrades: [] })
      prisma.user.findMany.mockResolvedValue([])
      expect(await service.listSubjects(admin, 'g1')).toEqual([])
      expect(prisma.subject.findMany).not.toHaveBeenCalled()
    })

    it('если о классе что-то известно, назначения учителей не подмешиваются', async () => {
      const { prisma, service } = setup({ lessons: ['math'], homework: [], grades: [] })
      prisma.user.findMany.mockResolvedValue([{ teachingSubjects: [{ id: 'bio' }] }])
      expect(idsOf(await service.listSubjects(admin, 'g1'))).toEqual(['math'])
      expect(prisma.user.findMany).not.toHaveBeenCalled()
    })
  })
})
