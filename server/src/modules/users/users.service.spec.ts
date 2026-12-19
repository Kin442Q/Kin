import { Test } from '@nestjs/testing'
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common'

import { UsersService } from './users.service'
import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { createPrismaMock, PrismaMock } from '../../test-utils/prisma-mock'
import { RedisService } from '../../infrastructure/redis/redis.service'
import { AccessService } from '../access/access.service'
import { createAccessMock, AccessMock, SECRET_HASH } from '../../test-utils/access-mock'

describe('UsersService', () => {
  let service: UsersService
  let prisma: PrismaMock
  let access: AccessMock
  let redis: { set: jest.Mock; del: jest.Mock }

  beforeEach(async () => {
    prisma = createPrismaMock()
    access = createAccessMock()
    redis = { set: jest.fn(), del: jest.fn() }
    const ref = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: PrismaService, useValue: prisma },
        { provide: AccessService, useValue: access },
        { provide: RedisService, useValue: redis },
      ],
    }).compile()
    service = ref.get(UsersService)
  })

  describe('setActive — отключение и включение пользователя', () => {
    const admin = { kindergartenId: 'k1', sub: 'adm', role: 'ADMIN' }
    const director = { kindergartenId: 'k1', sub: 'dir', role: 'SUPER_ADMIN' }
    const owner = { kindergartenId: null, sub: 'own', role: 'SUPER_ADMIN' }
    const target = (over: Record<string, unknown> = {}) => ({ id: 't1', role: 'TEACHER', kindergartenId: 'k1', ...over })
    beforeEach(() => {
      prisma.user.update.mockResolvedValue({ id: 't1', isActive: false })
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 })
    })

    it('отключает учителя своей школы и сразу закрывает его входы', async () => {
      prisma.user.findUnique.mockResolvedValue(target())
      await service.setActive(admin, 't1', false)
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 't1' }, data: { isActive: false }, select: { id: true, isActive: true } })
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: 't1', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      })
      expect(redis.set).toHaveBeenCalledWith('user:disabled:t1', true, expect.any(Number))
    })

    it('включение снимает пометку «отключён» и не трогает токены', async () => {
      prisma.user.findUnique.mockResolvedValue(target())
      await service.setActive(admin, 't1', true)
      expect(redis.del).toHaveBeenCalledWith('user:disabled:t1')
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled()
    })

    it('пользователь другой школы — отказ, ничего не меняется', async () => {
      prisma.user.findUnique.mockResolvedValue(target({ kindergartenId: 'k2' }))
      await expect(service.setActive(admin, 't1', false)).rejects.toThrow(ForbiddenException)
      await expect(service.setActive(director, 't1', false)).rejects.toThrow(ForbiddenException)
      expect(prisma.user.update).not.toHaveBeenCalled()
    })

    it('несуществующий пользователь — 404', async () => {
      prisma.user.findUnique.mockResolvedValue(null)
      await expect(service.setActive(admin, 'nope', false)).rejects.toThrow(NotFoundException)
    })

    it('себя отключить нельзя', async () => {
      prisma.user.findUnique.mockResolvedValue(target({ id: 'adm', role: 'ADMIN' }))
      await expect(service.setActive(admin, 'adm', false)).rejects.toThrow(ForbiddenException)
      prisma.user.findUnique.mockResolvedValue(target({ id: 'dir', role: 'SUPER_ADMIN' }))
      await expect(service.setActive(director, 'dir', false)).rejects.toThrow(ForbiddenException)
    })

    it('администратор не отключает директора, другого администратора и владельца', async () => {
      for (const role of ['SUPER_ADMIN', 'ADMIN', 'VIEWER']) {
        prisma.user.findUnique.mockResolvedValue(target({ role }))
        await expect(service.setActive(admin, 't1', false)).rejects.toThrow(ForbiddenException)
      }
      expect(prisma.user.update).not.toHaveBeenCalled()
    })

    it('директор школы управляет администратором, но не другим директором и не наблюдателем', async () => {
      prisma.user.findUnique.mockResolvedValue(target({ role: 'ADMIN' }))
      await service.setActive(director, 't1', false)
      expect(prisma.user.update).toHaveBeenCalledTimes(1)
      for (const role of ['SUPER_ADMIN', 'VIEWER']) {
        prisma.user.findUnique.mockResolvedValue(target({ role }))
        await expect(service.setActive(director, 't1', false)).rejects.toThrow(ForbiddenException)
      }
    })

    it('владелец платформы управляет любым, кроме себя', async () => {
      prisma.user.findUnique.mockResolvedValue(target({ role: 'SUPER_ADMIN', kindergartenId: 'k9' }))
      await service.setActive(owner, 't1', false)
      expect(prisma.user.update).toHaveBeenCalledTimes(1)
    })
  })

  describe('updateTeacher — классы только своей школы', () => {
    const teacher = { id: 'u2', role: 'TEACHER', kindergartenId: 'k1', lastLoginAt: null }
    it('чужой класс в teachingGroupIds или groupId — 400, ничего не записывается', async () => {
      prisma.user.findUnique.mockResolvedValue(teacher)
      prisma.group.findMany.mockResolvedValue([{ id: 'own' }]) // из двух классов своя школа знает один
      await expect(
        service.updateTeacher({ kindergartenId: 'k1' }, 'u2', { teachingGroupIds: ['own', 'foreign'] }),
      ).rejects.toThrow(BadRequestException)
      prisma.group.findMany.mockResolvedValue([])
      await expect(
        service.updateTeacher({ kindergartenId: 'k1' }, 'u2', { groupId: 'foreign' }),
      ).rejects.toThrow(BadRequestException)
      expect(prisma.user.update).not.toHaveBeenCalled()
    })
  })

  describe('listTeachers', () => {
    it('фильтрует по kindergartenId админа', async () => {
      prisma.user.findMany.mockResolvedValue([])
      await service.listTeachers({ kindergartenId: 'k1' })

      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { role: 'TEACHER', kindergartenId: 'k1' },
        }),
      )
    })

    it('без фильтра для глобального супер-админа', async () => {
      prisma.user.findMany.mockResolvedValue([])
      await service.listTeachers({ kindergartenId: null })

      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { role: 'TEACHER' },
        }),
      )
    })
  })

  describe('createTeacher', () => {
    const validDto = {
      fullName: 'Учитель Тест',
      phone: '+992901112233',
      email: 'teacher@school.tj',
    }

    it('403 если у админа нет kindergartenId', async () => {
      await expect(
        service.createTeacher({ kindergartenId: null }, validDto),
      ).rejects.toThrow(ForbiddenException)
    })

    it('пароль админ не вводит: в базу уходит хеш случайного секрета', async () => {
      prisma.user.findUnique.mockResolvedValue(null)
      prisma.user.findFirst.mockResolvedValue(null)
      prisma.user.create.mockResolvedValue({ id: 't1', email: 'ivan@school.tj', fullName: 'Учитель Тест', role: 'TEACHER' })

      await service.createTeacher({ kindergartenId: 'k1' }, { ...validDto, email: 'ivan@school.tj' })

      expect(prisma.user.create.mock.calls[0][0].data.passwordHash).toBe(SECRET_HASH)
    })

    it('email в нижнем регистре, доступ уходит письмом, пароля в ответе нет', async () => {
      prisma.user.findUnique.mockResolvedValue(null)
      prisma.user.findFirst.mockResolvedValue(null)
      prisma.user.create.mockResolvedValue({ id: 't1', email: 'ivan@school.tj', fullName: 'Учитель Тест', role: 'TEACHER' })

      const res = await service.createTeacher({ kindergartenId: 'k1' }, { ...validDto, email: 'Ivan@School.TJ' })

      expect(prisma.user.create.mock.calls[0][0].data.email).toBe('ivan@school.tj')
      expect(access.deliver).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }))
      expect(res.access).toEqual({ sent: true, email: 'ivan@school.tj' })
      expect(JSON.stringify(res)).not.toMatch(/password/i)
    })

    it('без настоящей почты учителя не создаём: служебные адреса не выдумываются', async () => {
      for (const email of [undefined, '', 'не-почта', 'teacher-1@kindergarten.local']) {
        await expect(service.createTeacher({ kindergartenId: 'k1' }, { ...validDto, email: email as never })).rejects.toThrow(/Укажите email/)
      }
      expect(prisma.user.create).not.toHaveBeenCalled()
      expect(access.deliver).not.toHaveBeenCalled()
    })

    it('письмо не ушло: учитель создан, пароль не выдаётся, причина видна', async () => {
      prisma.user.findUnique.mockResolvedValue(null)
      prisma.user.findFirst.mockResolvedValue(null)
      prisma.user.create.mockResolvedValue({ id: 't1', email: 'teacher@school.tj', fullName: 'Учитель Тест', role: 'TEACHER' })
      access.deliver.mockResolvedValue({ sent: false, email: 'teacher@school.tj', reason: 'NOT_CONFIGURED' })

      const res = await service.createTeacher({ kindergartenId: 'k1' }, validDto)

      expect(res.access).toMatchObject({ sent: false, reason: 'NOT_CONFIGURED' })
      expect(JSON.stringify(res)).not.toMatch(/password/i)
    })

    it('ошибки проверок (нет ФИО, занятый email) возникают до создания секрета и аккаунта', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'existing' })
      await expect(service.createTeacher({ kindergartenId: 'k1' }, { ...validDto, email: 'taken@kg.tj' })).rejects.toThrow(ConflictException)
      expect(prisma.user.create).not.toHaveBeenCalled()
      expect(access.deliver).not.toHaveBeenCalled()
    })

    it('старый клиент прислал пароль → понятный отказ, аккаунт не создаётся', async () => {
      await expect(
        service.createTeacher({ kindergartenId: 'k1' }, { ...validDto, email: 'a@b.tj', password: 'hack-123456' } as never),
      ).rejects.toThrow(/Пароль не задаётся/)
      expect(prisma.user.create).not.toHaveBeenCalled()
    })

    it('при правке учителя пароль тоже не принимается', async () => {
      await expect(service.updateTeacher({ kindergartenId: 'k1' }, 'u2', { password: 'hack-123456' } as never)).rejects.toThrow(/Пароль не задаётся/)
      expect(prisma.user.update).not.toHaveBeenCalled()
    })

    it('400 если нет ФИО', async () => {
      await expect(
        service.createTeacher(
          { kindergartenId: 'k1' },
          { ...validDto, fullName: '' },
        ),
      ).rejects.toThrow(BadRequestException)
    })

    it('400 если нет телефона', async () => {
      await expect(
        service.createTeacher(
          { kindergartenId: 'k1' },
          { ...validDto, phone: '' },
        ),
      ).rejects.toThrow(BadRequestException)
    })

    it('409 если email уже занят', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'existing' })
      await expect(
        service.createTeacher(
          { kindergartenId: 'k1' },
          { ...validDto, email: 'taken@kg.tj' },
        ),
      ).rejects.toThrow(ConflictException)
    })

    it('409 если телефон уже занят в этом садике', async () => {
      prisma.user.findUnique.mockResolvedValue(null)
      prisma.user.findFirst.mockResolvedValueOnce({ id: 'existing' })
      await expect(
        service.createTeacher({ kindergartenId: 'k1' }, validDto),
      ).rejects.toThrow(ConflictException)
    })

    it('класс другой школы привязать нельзя: 400, учитель не создаётся', async () => {
      prisma.user.findUnique.mockResolvedValue(null)
      prisma.user.findFirst.mockResolvedValue(null)
      prisma.group.findMany.mockResolvedValue([]) // в школе k1 такого класса нет
      await expect(
        service.createTeacher({ kindergartenId: 'k1' }, { ...validDto, groupId: 'foreign' }),
      ).rejects.toThrow(BadRequestException)
      expect(prisma.group.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { in: ['foreign'] }, kindergartenId: 'k1' } }),
      )
      expect(prisma.user.create).not.toHaveBeenCalled()
    })

    it('409 если у группы уже есть учитель', async () => {
      prisma.group.findMany.mockResolvedValue([{ id: 'g1' }])
      prisma.user.findUnique.mockResolvedValue(null)
      prisma.user.findFirst
        .mockResolvedValueOnce(null) // phone check
        .mockResolvedValueOnce({ id: 'existing-teacher' }) // group check
      await expect(
        service.createTeacher(
          { kindergartenId: 'k1' },
          { ...validDto, groupId: 'g1' },
        ),
      ).rejects.toThrow(ConflictException)
    })

    it('успешно создаёт учителя с kindergartenId', async () => {
      prisma.user.findUnique.mockResolvedValue(null)
      prisma.user.findFirst.mockResolvedValue(null)
      prisma.user.create.mockResolvedValue({
        id: 'new-teacher',
        email: 'teacher@school.tj',
        fullName: 'Учитель Тест',
        role: 'TEACHER',
        phone: '+992901112233',
        groupId: null,
        isActive: true,
        createdAt: new Date(),
      })

      const result = await service.createTeacher(
        { kindergartenId: 'k1' },
        validDto,
      )

      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            kindergartenId: 'k1',
            role: 'TEACHER',
          }),
        }),
      )
      expect(result.role).toBe('TEACHER')
    })
  })

  describe('updateTeacher', () => {
    it('404 если учитель не найден', async () => {
      prisma.user.findUnique.mockResolvedValue(null)
      await expect(
        service.updateTeacher({ kindergartenId: 'k1' }, 'missing', {}),
      ).rejects.toThrow(NotFoundException)
    })

    it('403 если учитель из другого садика', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u2',
        role: 'TEACHER',
        kindergartenId: 'k2',
      })
      await expect(
        service.updateTeacher({ kindergartenId: 'k1' }, 'u2', {}),
      ).rejects.toThrow(ForbiddenException)
    })

    it('обновляет учителя из своего садика', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u2',
        role: 'TEACHER',
        kindergartenId: 'k1',
      })
      prisma.user.update.mockResolvedValue({ id: 'u2', fullName: 'New' })

      await service.updateTeacher(
        { kindergartenId: 'k1' },
        'u2',
        { fullName: 'New' },
      )

      expect(prisma.user.update).toHaveBeenCalled()
    })

    describe('смена почты админом', () => {
      const teacher = { id: 'u2', role: 'TEACHER', kindergartenId: 'k1', email: 'old@school.tj', lastLoginAt: new Date('2026-11-01') }

      beforeEach(() => {
        prisma.user.findUnique.mockResolvedValue(teacher)
        prisma.user.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'u2', fullName: 'Учитель', email: data.email ?? 'old@school.tj' }))
        access.checkEmailChange.mockResolvedValue('new@school.tj')
      })

      it('адрес проверяется, записывается, а ссылка уходит на новый адрес', async () => {
        const res = await service.updateTeacher({ kindergartenId: 'k1', sub: 'adm' }, 'u2', { email: 'New@School.tj' })

        expect(access.checkEmailChange).toHaveBeenCalledWith({ kindergartenId: 'k1', sub: 'adm' }, teacher, 'New@School.tj')
        expect(prisma.user.update.mock.calls[0][0].data).toEqual({ email: 'new@school.tj' })
        expect(access.deliver).toHaveBeenCalledWith(expect.objectContaining({ id: 'u2', email: 'new@school.tj' }), 'RESET')
        expect(res.access).toEqual({ sent: true, email: 'new@school.tj' })
      })

      it('учитель ни разу не входил — приглашение', async () => {
        prisma.user.findUnique.mockResolvedValue({ ...teacher, lastLoginAt: null })
        await service.updateTeacher({ kindergartenId: 'k1', sub: 'adm' }, 'u2', { email: 'new@school.tj' })
        expect(access.deliver).toHaveBeenCalledWith(expect.anything(), 'INVITE')
      })

      it('почту не меняли — письма нет', async () => {
        access.checkEmailChange.mockResolvedValue(null)
        const res = await service.updateTeacher({ kindergartenId: 'k1', sub: 'adm' }, 'u2', { fullName: 'Новое имя' })
        expect(access.deliver).not.toHaveBeenCalled()
        expect(res.access).toBeNull()
      })

      it('плохой или занятый адрес: запись не делается', async () => {
        access.checkEmailChange.mockRejectedValue(new ConflictException('занят'))
        await expect(service.updateTeacher({ kindergartenId: 'k1', sub: 'adm' }, 'u2', { email: 'x@y.tj' })).rejects.toThrow(ConflictException)
        expect(prisma.user.update).not.toHaveBeenCalled()
      })
    })
  })

  describe('deleteTeacher', () => {
    it('403 если учитель из другого садика', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u2',
        role: 'TEACHER',
        kindergartenId: 'k2',
      })
      await expect(
        service.deleteTeacher({ kindergartenId: 'k1' }, 'u2'),
      ).rejects.toThrow(ForbiddenException)
    })

    it('успешно удаляет учителя своего садика', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u2',
        role: 'TEACHER',
        kindergartenId: 'k1',
      })
      prisma.user.delete.mockResolvedValue({ id: 'u2' })

      const res = await service.deleteTeacher({ kindergartenId: 'k1' }, 'u2')
      expect(res.success).toBe(true)
    })
  })
})
