import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'

import { SchoolService, UpsertGradeDto } from './school.module'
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

const base = { studentId: 'st1', subjectId: 'rus', date: '2026-12-07' }

function setup() {
  const prisma: PrismaMock = createPrismaMock()
  const push = { sendToStudentParents: jest.fn().mockResolvedValue(undefined) }
  const service = new SchoolService(prisma as never, push as never)
  prisma.user.findUnique.mockResolvedValue({ groupId: 'g1', teachingGroups: [] })
  prisma.subject.findMany.mockResolvedValue([{ id: 'rus' }])
  prisma.student.findUnique.mockResolvedValue({ id: 'st1', groupId: 'g1', kindergartenId: 'kA' })
  prisma.subject.findUnique.mockResolvedValue({ id: 'rus', kindergartenId: 'kA' })
  prisma.grade.create.mockResolvedValue({ id: 'gr1', subject: { name: 'Русский язык' } })
  return { prisma, push, service }
}

describe('SchoolService — изложение', () => {
  it.each([
    [[6, 7], 6.5],
    [[7, 8], 7.5],
    [[7, 7], 7],
    [[10, 8], 9],
    [[1, 2], 1.5],
    [[10, 10], 10],
  ])('из оценок %j итог %d — без округления', async (essayParts, expected) => {
    const { prisma, service } = setup()
    await service.upsertGrade(teacher, { ...base, essayParts })
    expect(prisma.grade.create.mock.calls[0][0].data).toMatchObject({ value: expected, essayParts, type: 'OTHER' })
  })

  it('итог считает сервер: присланные value и type не берутся', async () => {
    const { prisma, service } = setup()
    await service.upsertGrade(teacher, { ...base, essayParts: [4, 6], value: 10, type: 'EXAM' })
    expect(prisma.grade.create.mock.calls[0][0].data).toMatchObject({ value: 5, type: 'OTHER' })
  })

  it('родителю в уведомлении — итог с подписью «Изложение»', async () => {
    const { push, service } = setup()
    await service.upsertGrade(teacher, { ...base, essayParts: [6, 7], comment: 'Хорошо' })
    expect(push.sendToStudentParents.mock.calls[0][1].body).toBe('6,5 · Изложение · Хорошо')
  })

  it('обычная оценка сохраняется как раньше, без essayParts', async () => {
    const { prisma, push, service } = setup()
    await service.upsertGrade(teacher, { ...base, value: 9 })
    const data = prisma.grade.create.mock.calls[0][0].data
    expect(data).toMatchObject({ value: 9, type: 'CLASSWORK' })
    expect(data).not.toHaveProperty('essayParts')
    expect(push.sendToStudentParents.mock.calls[0][1].body).toBe('9')
  })
})

describe('UpsertGradeDto — изложение', () => {
  // те же настройки, что у ValidationPipe в main.ts
  const errorsFor = async (patch: Record<string, unknown>) => {
    const errors = await validate(plainToInstance(UpsertGradeDto, { ...base, ...patch }), {
      whitelist: true,
      forbidNonWhitelisted: true,
    })
    return errors.map((e) => e.property)
  }

  it('две целые оценки от 1 до 10 принимаются без value', async () => {
    expect(await errorsFor({ essayParts: [1, 10] })).toEqual([])
  })

  it('обычная оценка по-прежнему требует value', async () => {
    expect(await errorsFor({ value: 5 })).toEqual([])
    expect(await errorsFor({})).toEqual(['value'])
    expect(await errorsFor({ essayParts: null })).toEqual(['value'])
  })

  it.each([[[6]], [[6, 7, 8]], [[6, 11]], [[0, 7]], [[6.5, 7]], [['6', 7]], ['6,7']])(
    'essayParts = %j отклоняется',
    async (essayParts) => {
      expect(await errorsFor({ essayParts })).toEqual(['essayParts'])
    },
  )
})
