import { NotFoundException } from '@nestjs/common'

import { TimeTrackingService } from './time-tracking.service'
import { createPrismaMock, PrismaMock } from '../../test-utils/prisma-mock'
import type { AuthUser } from '../../common/types/jwt-payload'

const adminK1: AuthUser = { sub: 'adm', email: 'a@s.tj', role: 'ADMIN', kindergartenId: 'k1', groupId: null, childId: null }
const owner: AuthUser = { ...adminK1, sub: 'own', role: 'SUPER_ADMIN', kindergartenId: null }

describe('TimeTrackingService — табель и ставки только своей школы', () => {
  let prisma: PrismaMock
  let service: TimeTrackingService

  beforeEach(() => {
    prisma = createPrismaMock()
    service = new TimeTrackingService(prisma as never)
  })

  const entry = (kindergartenId: string) => ({
    id: 'e1',
    checkIn: new Date('2026-12-01T05:00:00Z'),
    checkOut: new Date('2026-12-01T10:00:00Z'),
    user: { kindergartenId },
  })

  it('запись другой школы нельзя ни править, ни удалять — 404', async () => {
    prisma.timeEntry.findUnique.mockResolvedValue(entry('k2'))
    await expect(service.updateEntry(adminK1, 'e1', { note: 'x' } as never)).rejects.toThrow(NotFoundException)
    await expect(service.deleteEntry(adminK1, 'e1')).rejects.toThrow(NotFoundException)
    expect(prisma.timeEntry.update).not.toHaveBeenCalled()
    expect(prisma.timeEntry.delete).not.toHaveBeenCalled()
  })

  it('запись своей школы правится и удаляется; владелец платформы — любую', async () => {
    prisma.timeEntry.findUnique.mockResolvedValue(entry('k1'))
    prisma.timeEntry.update.mockResolvedValue({})
    prisma.timeEntry.delete.mockResolvedValue({})
    await service.updateEntry(adminK1, 'e1', { note: 'больничный' } as never)
    await service.deleteEntry(adminK1, 'e1')
    prisma.timeEntry.findUnique.mockResolvedValue(entry('k2'))
    await service.deleteEntry(owner, 'e1')
    expect(prisma.timeEntry.update).toHaveBeenCalledTimes(1)
    expect(prisma.timeEntry.delete).toHaveBeenCalledTimes(2)
  })

  it('ставку учителя другой школы менять нельзя — 404', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 't1', role: 'TEACHER', kindergartenId: 'k2' })
    await expect(service.setTeacherSalary(adminK1, 't1', { hourlyRate: 1 } as never)).rejects.toThrow(NotFoundException)
    expect(prisma.user.update).not.toHaveBeenCalled()
  })

  it('ставку учителя своей школы менять можно', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 't1', role: 'TEACHER', kindergartenId: 'k1' })
    prisma.user.update.mockResolvedValue({ id: 't1' })
    await service.setTeacherSalary(adminK1, 't1', { hourlyRate: 50 } as never)
    expect(prisma.user.update).toHaveBeenCalledTimes(1)
  })
})
