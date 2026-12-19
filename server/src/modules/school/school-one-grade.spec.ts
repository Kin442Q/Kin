import { ConflictException } from '@nestjs/common'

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

const base = { studentId: 'st1', subjectId: 'astro', date: '2026-12-16' }
const ALREADY = 'За этот день уже есть оценка. Чтобы исправить, удалите её и поставьте новую.'

interface Row {
  id: string
  studentId: string
  subjectId: string
  date: Date
}

/** Мок с «таблицей» оценок и очередью вместо замка Postgres. */
function setup() {
  const prisma: PrismaMock = createPrismaMock()
  const push = { sendToStudentParents: jest.fn().mockResolvedValue(undefined) }
  const rows: Row[] = []
  const service = new SchoolService(prisma as never, push as never)
  prisma.user.findUnique.mockResolvedValue({ groupId: 'g1', teachingGroups: [] })
  prisma.subject.findMany.mockResolvedValue([{ id: 'astro' }, { id: 'phys' }])
  prisma.student.findUnique.mockResolvedValue({ id: 'st1', groupId: 'g1', kindergartenId: 'kA' })
  prisma.subject.findUnique.mockResolvedValue({ id: 'astro', kindergartenId: 'kA' })
  prisma.grade.findFirst.mockImplementation(async ({ where }: any) => {
    return (
      rows.find(
        (r) => r.studentId === where.studentId && r.subjectId === where.subjectId && r.date.getTime() === where.date.getTime(),
      ) ?? null
    )
  })
  prisma.grade.create.mockImplementation(async ({ data }: any) => {
    const row = { id: `gr${rows.length + 1}`, studentId: data.studentId, subjectId: data.subjectId, date: data.date }
    rows.push(row)
    return { ...row, subject: { name: 'Астрономия' } }
  })
  return { prisma, push, service, rows }
}

describe('SchoolService — одна оценка в день', () => {
  it('первая оценка за день сохраняется, вторая по тому же предмету — отказ, родителю второе уведомление не уходит', async () => {
    const { prisma, push, service, rows } = setup()
    await service.upsertGrade(teacher, { ...base, value: 10 })
    const second = service.upsertGrade(teacher, { ...base, value: 9 })

    await expect(second).rejects.toThrow(ConflictException)
    await expect(service.upsertGrade(teacher, { ...base, value: 9 })).rejects.toThrow(ALREADY)
    expect(rows).toHaveLength(1)
    expect(prisma.grade.create).toHaveBeenCalledTimes(1)
    expect(push.sendToStudentParents).toHaveBeenCalledTimes(1)
  })

  it('другой вид оценки (контрольная, изложение) в тот же день — тоже нельзя', async () => {
    const { service, rows } = setup()
    await service.upsertGrade(teacher, { ...base, value: 10 })
    await expect(service.upsertGrade(teacher, { ...base, value: 8, type: 'CONTROL' })).rejects.toThrow(ConflictException)
    await expect(service.upsertGrade(teacher, { ...base, essayParts: [6, 7] })).rejects.toThrow(ConflictException)
    expect(rows).toHaveLength(1)
  })

  it('другой день и другой предмет — можно', async () => {
    const { prisma, service, rows } = setup()
    await service.upsertGrade(teacher, { ...base, value: 10 })
    await service.upsertGrade(teacher, { ...base, date: '2026-12-17', value: 9 })
    prisma.subject.findUnique.mockResolvedValue({ id: 'phys', kindergartenId: 'kA' })
    await service.upsertGrade(teacher, { ...base, subjectId: 'phys', value: 8 })
    expect(rows).toHaveLength(3)
  })

  it('дата со временем считается тем же днём', async () => {
    const { service, rows } = setup()
    await service.upsertGrade(teacher, { ...base, value: 10 })
    await expect(
      service.upsertGrade(teacher, { ...base, date: '2026-12-16T09:30:00.000Z', value: 9 }),
    ).rejects.toThrow(ConflictException)
    expect(rows[0].date.toISOString()).toBe('2026-12-16T00:00:00.000Z')
    expect(rows).toHaveLength(1)
  })

  it('проверка и запись идут в одной транзакции под замком', async () => {
    const { prisma, service } = setup()
    await service.upsertGrade(teacher, { ...base, value: 10 })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    const [strings, key] = prisma.$queryRaw.mock.calls[0]
    expect(strings.join('?')).toContain('pg_advisory_xact_lock')
    expect(key).toBe('grade:st1:astro:2026-12-16')
    expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(prisma.grade.findFirst.mock.invocationCallOrder[0])
  })
})
