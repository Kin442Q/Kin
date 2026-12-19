import { ForbiddenException } from '@nestjs/common'

import { DiaryService } from './diary.module'
import type { PrismaService } from '../../infrastructure/prisma/prisma.service'
import type { PushService } from '../push/push.module'
import { ClassAccessService } from '../class-access/class-access.service'
import { createPrismaMock, PrismaMock } from '../../test-utils/prisma-mock'
import type { AuthUser } from '../../common/types/jwt-payload'

const base = { email: 'x@s.tj', kindergartenId: 'k1', groupId: 'g1', childId: null }
const teacher: AuthUser = { ...base, sub: 't1', role: 'TEACHER' }
const admin: AuthUser = { ...base, sub: 'adm', role: 'ADMIN', groupId: null }
const adminOther: AuthUser = { ...admin, sub: 'adm2', kindergartenId: 'k2' }

describe('DiaryService — доступ учителя к классам', () => {
  let prisma: PrismaMock
  let service: DiaryService

  beforeEach(() => {
    prisma = createPrismaMock()
    const push = { sendToGroupParents: jest.fn().mockResolvedValue(undefined) }
    service = new DiaryService(
      prisma as unknown as PrismaService,
      push as unknown as PushService,
      new ClassAccessService(prisma as unknown as PrismaService),
    )
    // учитель ведёт g1 (основной) и g2; токен помнит только g1
    prisma.user.findUnique.mockResolvedValue({ groupId: 'g1', teachingGroups: [{ id: 'g2' }] })
    prisma.diaryEntry.findUnique.mockResolvedValue(null)
    prisma.kidNote.findUnique.mockResolvedValue(null)
    prisma.kidNote.findMany.mockResolvedValue([])
  })

  it('дневник: любой из его классов — можно, чужой класс — 403', async () => {
    await expect(service.getGroupDiary(teacher, 'g1', '2026-11-04')).resolves.toBeNull()
    await expect(service.getGroupDiary(teacher, 'g2', '2026-11-04')).resolves.toBeNull()
    await expect(service.getGroupDiary(teacher, 'g3', '2026-11-04')).rejects.toThrow(ForbiddenException)
    await expect(service.listKidNotesForGroup(teacher, 'g3', '2026-11-04')).rejects.toThrow(ForbiddenException)
  })

  it('заметка про ученика: из его класса — можно, из чужого — 403 и ничего не пишется', async () => {
    prisma.student.findUnique.mockResolvedValue({ id: 's2', groupId: 'g2', kindergartenId: 'k1' })
    prisma.kidNote.upsert.mockResolvedValue({ id: 'n1' })
    await expect(service.upsertKidNote(teacher, { studentId: 's2', date: '2026-11-04' })).resolves.toBeDefined()

    prisma.kidNote.upsert.mockClear()
    prisma.student.findUnique.mockResolvedValue({ id: 's9', groupId: 'g3', kindergartenId: 'k1' })
    await expect(service.upsertKidNote(teacher, { studentId: 's9', date: '2026-11-04' })).rejects.toThrow(
      ForbiddenException,
    )
    await expect(service.getKidNote(teacher, 's9', '2026-11-04')).rejects.toThrow(ForbiddenException)
    expect(prisma.kidNote.upsert).not.toHaveBeenCalled()
  })

  it('учитель без классов не видит ни одного дневника', async () => {
    prisma.user.findUnique.mockResolvedValue({ groupId: null, teachingGroups: [] })
    await expect(service.getGroupDiary(teacher, 'g1', '2026-11-04')).rejects.toThrow(ForbiddenException)
  })

  it('админ школы — любой её класс, чужой школы — 403', async () => {
    prisma.group.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      kindergartenId: 'k1',
    }))
    await expect(service.getGroupDiary(admin, 'g3', '2026-11-04')).resolves.toBeNull()
    await expect(service.getGroupDiary(adminOther, 'g3', '2026-11-04')).rejects.toThrow(ForbiddenException)
  })
})
