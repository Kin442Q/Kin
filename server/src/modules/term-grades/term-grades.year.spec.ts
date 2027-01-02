import { BadRequestException, ForbiddenException } from '@nestjs/common'

import { TermGradesService } from './term-grades.service'
import { calculatePeriodGrade } from './term-grade-calc'
import { buildStudentTermReport } from './term-grade-report'
import { ClassAccessService } from '../class-access/class-access.service'
import { createPrismaMock } from '../../test-utils/prisma-mock'
import type { PrismaService } from '../../infrastructure/prisma/prisma.service'
import type { AuthUser } from '../../common/types/jwt-payload'

const teacher: AuthUser = { sub: 't1', email: 't@s.tj', role: 'TEACHER', kindergartenId: 'kA', groupId: null, childId: null }
const d = (s: string) => new Date(s)
const q = (n: number, from: string, to: string) => ({ id: `q${n}`, name: `${n} четверть`, type: 'QUARTER', kindergartenId: 'kA', startDate: d(from), endDate: d(to) })
const Q1 = q(1, '2026-09-01', '2026-11-03')
const Q2 = q(2, '2026-11-10', '2026-12-31')
const Q3 = q(3, '2027-01-10', '2027-03-20')
const Q4 = q(4, '2027-04-01', '2027-05-31')
const subject = { id: 'math', name: 'Алгебра', color: '#000' }

function setup(terms: (typeof Q1)[], manual: { termId: string; value: number; studentId?: string }[] = []) {
  const prisma = createPrismaMock()
  const service = new TermGradesService(prisma as unknown as PrismaService, new ClassAccessService(prisma as unknown as PrismaService))
  const rows = manual.map((m) => ({ studentId: 'st1', subjectId: 'math', setAt: d('2027-01-02'), setBy: null, subject, ...m }))
  prisma.term.findMany.mockResolvedValue(terms)
  prisma.term.create.mockImplementation(async (a: { data: object }) => ({ id: 'new', ...a.data }))
  prisma.subject.findUnique.mockResolvedValue({ id: 'math', kindergartenId: 'kA' })
  prisma.subject.findFirst.mockResolvedValue({ id: 'math' })
  prisma.kindergarten.findUnique.mockResolvedValue({ gradeScale: 'TEN' })
  prisma.user.findUnique.mockResolvedValue({ groupId: 'g1', teachingGroups: [] })
  prisma.group.findUnique.mockResolvedValue({ id: 'g1', kindergartenId: 'kA' })
  prisma.student.findMany.mockResolvedValue([{ id: 'st1' }])
  prisma.grade.findMany.mockResolvedValue([])
  prisma.termGrade.findMany.mockImplementation(async (a: { where: { termId: string | { in: string[] } } }) =>
    rows.filter((r) => (typeof a.where.termId === 'string' ? r.termId === a.where.termId : a.where.termId.in.includes(r.termId))),
  )
  prisma.$queryRaw = jest.fn()
  return { prisma, service }
}
const dto = (quarter: number, value: number | null, studentId = 'st1') => ({ groupId: 'g1', subjectId: 'math', marks: [{ studentId, quarter, value }] })

describe('Полугодовая и годовая', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(d('2027-01-02T08:00:00Z')))
  afterEach(() => jest.useRealTimers())

  it('среднее итогов; годовая — по четырём четвертям, без двойного округления', () => {
    expect(calculatePeriodGrade([8, 7])).toEqual({ value: 8, average: 7.5, parts: [8, 7] })
    expect(calculatePeriodGrade([5, 4, 4, 4])?.value).toBe(4)
    expect(calculatePeriodGrade([8, null])).toBeNull()
  })

  it('итоги 1 и 2 четверти дают первое полугодие, хотя обычных оценок нет', async () => {
    const { service } = setup([Q1, Q2], [{ termId: 'q1', value: 8 }, { termId: 'q2', value: 9 }])
    const res = await service.year(teacher, { groupId: 'g1', subjectId: 'math' })
    expect(res.quarters.map((x) => [x.term?.id ?? null, x.started])).toEqual([['q1', true], ['q2', true], [null, false], [null, false]])
    expect(res.items[0]).toMatchObject({ half1: { value: 9, average: 8.5 }, half2: null, year: null })
  })

  it('нет 1 четверти — создаётся при сохранении, итог пишется от имени учителя', async () => {
    const { prisma, service } = setup([Q2])
    await service.setYear(teacher, dto(1, 8))
    expect(prisma.term.create).toHaveBeenCalledTimes(1)
    expect(prisma.term.create.mock.calls[0][0].data).toMatchObject({ name: '1 четверть', startDate: d('2026-09-01'), kindergartenId: 'kA' })
    expect(prisma.termGrade.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ studentId: 'st1', subjectId: 'math', termId: 'new', value: 8, setById: 't1' }),
    ])
  })

  it('пустое значение убирает оценку учителя и четверть не создаёт', async () => {
    const { prisma, service } = setup([Q1])
    await service.setYear(teacher, dto(1, null))
    expect(prisma.termGrade.deleteMany).toHaveBeenCalledWith({ where: { subjectId: 'math', termId: 'q1', studentId: { in: ['st1'] } } })
    expect(prisma.termGrade.createMany.mock.calls[0][0].data).toEqual([])
    await service.setYear(teacher, dto(2, null))
    expect(prisma.term.create).not.toHaveBeenCalled()
  })

  it('отказы: директор, чужой ученик, чужой класс, вне шкалы, будущая четверть, повтор', async () => {
    const { prisma, service } = setup([Q1, Q2, Q3])
    await expect(service.setYear({ ...teacher, role: 'ADMIN' }, dto(1, 8))).rejects.toThrow(ForbiddenException)
    await expect(service.setYear(teacher, dto(1, 8, 'чужой'))).rejects.toThrow(ForbiddenException)
    await expect(service.setYear(teacher, dto(1, 11))).rejects.toThrow('от 1 до 10')
    await expect(service.setYear(teacher, dto(3, 8))).rejects.toThrow('ещё не началась')
    const twice = dto(1, 8)
    await expect(service.setYear(teacher, { ...twice, marks: [...twice.marks, ...twice.marks] })).rejects.toThrow(BadRequestException)
    prisma.subject.findFirst.mockResolvedValue(null)
    await expect(service.setYear(teacher, dto(1, 8))).rejects.toThrow('не выдан')
    prisma.user.findUnique.mockResolvedValue({ groupId: 'g2', teachingGroups: [] })
    await expect(service.setYear(teacher, dto(1, 8))).rejects.toThrow('не ваш класс')
    expect(prisma.termGrade.createMany).not.toHaveBeenCalled()
  })

  it('родителю: полугодие после своей четверти, год — последним', async () => {
    const all = setup([Q1, Q2, Q3, Q4], [1, 2, 3, 4].map((n) => ({ termId: `q${n}`, value: n + 5 })))
    const report = await buildStudentTermReport(all.prisma as unknown as PrismaService, { id: 'st1', kindergartenId: 'kA' })
    expect(report.terms.map((t) => [t.name, t.subjects[0].value])).toEqual([
      ['1 четверть', 6], ['2 четверть', 7], ['1 полугодие', 7], ['3 четверть', 8], ['4 четверть', 9], ['2 полугодие', 9], ['Годовая', 8],
    ])
    expect(report.terms[2]).toMatchObject({ type: 'HALF', number: 1, finished: true, subjects: [{ parts: [6, 7], average: 6.5 }] })

    const half = setup([Q1, Q2], [{ termId: 'q2', value: 7 }])
    const only = await buildStudentTermReport(half.prisma as unknown as PrismaService, { id: 'st1', kindergartenId: 'kA' })
    expect(only.terms.map((t) => t.name)).toEqual(['2 четверть'])
  })
})
