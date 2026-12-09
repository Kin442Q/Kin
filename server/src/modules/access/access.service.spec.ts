import { Test } from '@nestjs/testing'
import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common'

import { AccessService, assertNoPassword, requireInviteEmail } from './access.service'
import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { MailService } from '../mail/mail.service'
import { PasswordTokensService, SEND_COOLDOWN_SECONDS, resendTooSoon } from '../password-tokens/password-tokens.service'
import { createPrismaMock, PrismaMock } from '../../test-utils/prisma-mock'
import type { AuthUser } from '../../common/types/jwt-payload'

const admin: AuthUser = { sub: 'adm', email: 'adm@school.tj', role: 'ADMIN', kindergartenId: 'k1', groupId: null, childId: null }

describe('assertNoPassword', () => {
  it('пароль в запросе → 400 с объяснением; пустое тело и undefined — можно', () => {
    expect(() => assertNoPassword({ fullName: 'Х', password: 'abc12345' })).toThrow(BadRequestException)
    expect(() => assertNoPassword({ fullName: 'Х', password: 'abc12345' })).toThrow(/по ссылке из письма/)
    expect(() => assertNoPassword({ fullName: 'Х' })).not.toThrow()
    expect(() => assertNoPassword({ fullName: 'Х', password: undefined })).not.toThrow()
    expect(() => assertNoPassword(null)).not.toThrow()
    expect(() => assertNoPassword(undefined)).not.toThrow()
  })
})

describe('requireInviteEmail', () => {
  it('настоящий адрес — в нижнем регистре и без пробелов', () => {
    expect(requireInviteEmail('  Teacher@School.TJ ')).toBe('teacher@school.tj')
  })

  it('нет адреса, мусор или служебный адрес — 400: доступ выдаётся только письмом', () => {
    for (const bad of [undefined, null, '', '   ', 'не-почта', 'st1abc@students.local', 'staff-1@kindergarten.local', 'parent-1@no-email.local']) {
      expect(() => requireInviteEmail(bad)).toThrow(BadRequestException)
    }
    expect(() => requireInviteEmail('')).toThrow(/Укажите email/)
  })
})

describe('AccessService', () => {
  let service: AccessService
  let prisma: PrismaMock
  let mail: { send: jest.Mock }
  let tokens: { issue: jest.Mock; cooldownLeft: jest.Mock; discard: jest.Mock }

  beforeEach(async () => {
    prisma = createPrismaMock()
    mail = { send: jest.fn().mockResolvedValue({ sent: true }) }
    tokens = {
      issue: jest.fn().mockResolvedValue({ token: 'tok', link: 'https://tahlilgar.cyou/set-password?token=tok', hours: 48 }),
      cooldownLeft: jest.fn().mockResolvedValue(0),
      discard: jest.fn().mockResolvedValue(undefined),
    }
    const ref = await Test.createTestingModule({
      providers: [
        AccessService,
        { provide: PrismaService, useValue: prisma },
        { provide: MailService, useValue: mail },
        { provide: PasswordTokensService, useValue: tokens },
      ],
    }).compile()
    service = ref.get(AccessService)
  })

  describe('newSecret', () => {
    it('отдаёт только хеш: пароль никому не известен; каждый раз новый', async () => {
      const a = await service.newSecret()
      const b = await service.newSecret()

      expect(Object.keys(a)).toEqual(['hash'])
      expect(a.hash).toMatch(/^\$2[aby]\$/)
      expect(a.hash).not.toBe(b.hash)
    })
  })

  describe('deliver — письмо со ссылкой', () => {
    const account = { id: 'u1', email: 'teacher@school.tj', fullName: 'Рахимова Нигина' }

    it('приглашение: одноразовая ссылка в письме на адрес человека', async () => {
      const grant = await service.deliver(account)

      expect(grant).toEqual({ sent: true, email: 'teacher@school.tj', purpose: 'INVITE', hours: 48, resendAfter: SEND_COOLDOWN_SECONDS })
      expect(tokens.issue).toHaveBeenCalledWith('u1', 'INVITE', undefined)
      expect(tokens.discard).not.toHaveBeenCalled()
      const sent = mail.send.mock.calls[0][0]
      expect(sent.to).toBe('teacher@school.tj')
      expect(sent.html).toContain('https://tahlilgar.cyou/set-password?token=tok')
    })

    it('смена пароля: ссылка типа RESET', async () => {
      await service.deliver(account, 'RESET')
      expect(tokens.issue).toHaveBeenCalledWith('u1', 'RESET', undefined)
    })

    it('выдача ссылки сказала «слишком рано» (429): это не сбой почты, ответ уходит человеку как есть', async () => {
      tokens.issue.mockRejectedValue(resendTooSoon(33))

      const err = await service.deliver(account, 'RESET', { cooldownSeconds: 60 }).catch((e) => e)

      expect(err).toBeInstanceOf(HttpException)
      expect(err.getStatus()).toBe(429)
      expect(err.getResponse()).toMatchObject({ code: 'RESEND_TOO_SOON', retryAfter: 33 })
      expect(mail.send).not.toHaveBeenCalled()
      expect(tokens.issue).toHaveBeenCalledWith('u1', 'RESET', { cooldownSeconds: 60 })
    })

    it('письмо не ушло — аккаунт остаётся, причина видна, пароль не выдаётся', async () => {
      mail.send.mockResolvedValue({ sent: false, reason: 'NOT_CONFIGURED' })

      const grant = await service.deliver(account)

      expect(grant).toEqual({ sent: false, email: 'teacher@school.tj', reason: 'NOT_CONFIGURED', detail: undefined, resendAfter: 0 })
      expect(JSON.stringify(grant)).not.toMatch(/password/i)
      expect(prisma.user.update).not.toHaveBeenCalled()
    })

    it('письмо не ушло: ссылка, которой у человека нет, убирается — повтор не ждёт паузу', async () => {
      mail.send.mockResolvedValue({ sent: false, reason: 'REJECTED', detail: 'domain not verified' })

      const grant = await service.deliver(account)

      expect(grant).toMatchObject({ sent: false, reason: 'REJECTED', detail: 'domain not verified', resendAfter: 0 })
      expect(tokens.discard).toHaveBeenCalledWith('tok')
    })

    it('письмо ушло: ссылка остаётся, а в ответе — срок и пауза для кнопки «ещё раз»', async () => {
      tokens.issue.mockResolvedValue({ token: 'tok2', link: 'https://x.test/set-password?token=tok2', hours: 2 })

      const grant = await service.deliver(account, 'RESET')

      expect(grant).toMatchObject({ sent: true, purpose: 'RESET', hours: 2, resendAfter: 60 })
      expect(tokens.discard).not.toHaveBeenCalled()
    })

    it('сбой при выдаче ссылки не роняет создание аккаунта', async () => {
      tokens.issue.mockRejectedValue(new Error('db down'))

      await expect(service.deliver(account)).resolves.toMatchObject({ sent: false, reason: 'NETWORK', resendAfter: 0 })
      expect(tokens.discard).not.toHaveBeenCalled()
    })
  })

  describe('sendLink — письмо от админа', () => {
    const teacher = {
      id: 't1',
      email: 'teacher@school.tj',
      fullName: 'Рахимова Нигина',
      role: 'TEACHER',
      kindergartenId: 'k1',
      lastLoginAt: null,
    }

    it('ещё не входил — приглашение; входил — ссылка для смены пароля; пароль не меняется', async () => {
      prisma.user.findUnique.mockResolvedValue(teacher)
      await service.sendLink(admin, 't1')
      expect(tokens.issue).toHaveBeenLastCalledWith('t1', 'INVITE', { cooldownSeconds: SEND_COOLDOWN_SECONDS })

      prisma.user.findUnique.mockResolvedValue({ ...teacher, lastLoginAt: new Date() })
      await service.sendLink(admin, 't1')
      expect(tokens.issue).toHaveBeenLastCalledWith('t1', 'RESET', { cooldownSeconds: SEND_COOLDOWN_SECONDS })
      expect(prisma.user.update).not.toHaveBeenCalled()
    })

    it('несуществующего пользователя нет — 404', async () => {
      prisma.user.findUnique.mockResolvedValue(null)
      await expect(service.sendLink(admin, 'x')).rejects.toThrow(NotFoundException)
    })

    it('человек из другой школы — 403', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...teacher, kindergartenId: 'k2' })
      await expect(service.sendLink(admin, 't1')).rejects.toThrow(ForbiddenException)
    })

    it('себе ссылку отсюда не шлют, директору и владельцу — нельзя', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...teacher, id: 'adm' })
      await expect(service.sendLink(admin, 'adm')).rejects.toThrow(/в настройках/)

      prisma.user.findUnique.mockResolvedValue({ ...teacher, role: 'SUPER_ADMIN' })
      await expect(service.sendLink(admin, 't1')).rejects.toThrow(BadRequestException)
    })

    it('без настоящего email — 400 с подсказкой добавить почту', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...teacher, email: 'st1@students.local' })
      await expect(service.sendLink(admin, 't1')).rejects.toThrow(/не указан email/)
    })

    it('«ещё раз» слишком рано: 429 с retryAfter, второе письмо не уходит', async () => {
      prisma.user.findUnique.mockResolvedValue(teacher)
      tokens.cooldownLeft.mockResolvedValue(41)

      const err = await service.sendLink(admin, 't1').catch((e) => e)

      expect(err).toBeInstanceOf(HttpException)
      expect(err.getStatus()).toBe(429)
      expect(err.getResponse()).toMatchObject({ code: 'RESEND_TOO_SOON', retryAfter: 41 })
      expect(err.getResponse().message).toContain('41 сек')
      expect(mail.send).not.toHaveBeenCalled()
      expect(tokens.issue).not.toHaveBeenCalled()
      expect(tokens.cooldownLeft).toHaveBeenCalledWith('t1')
    })

    it('пачка одновременных «ещё раз»: пауза проверена и под замком — 429 из выдачи ссылки доходит до админа', async () => {
      prisma.user.findUnique.mockResolvedValue(teacher)
      tokens.issue.mockRejectedValue(resendTooSoon(58))

      const err = await service.sendLink(admin, 't1').catch((e) => e)

      expect(err.getStatus()).toBe(429)
      expect(err.getResponse()).toMatchObject({ code: 'RESEND_TOO_SOON', retryAfter: 58 })
      expect(mail.send).not.toHaveBeenCalled()
      expect(tokens.discard).not.toHaveBeenCalled()
    })

    it('пауза идёт по самому человеку: чужой школы и самому себе — отказ раньше проверки паузы', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...teacher, kindergartenId: 'k2' })
      await expect(service.sendLink(admin, 't1')).rejects.toThrow(ForbiddenException)
      expect(tokens.cooldownLeft).not.toHaveBeenCalled()
    })
  })

  describe('checkEmailChange — админ меняет человеку почту', () => {
    const target = { id: 't1', email: 'old@school.tj' }

    it('новый настоящий адрес — в нижнем регистре, без пробелов', async () => {
      prisma.user.findUnique.mockResolvedValue(null)
      await expect(service.checkEmailChange(admin, target, '  New.Teacher@School.TJ ')).resolves.toBe('new.teacher@school.tj')
    })

    it('пусто или тот же адрес (в любом регистре) — менять нечего, письмо не нужно', async () => {
      await expect(service.checkEmailChange(admin, target, undefined)).resolves.toBeNull()
      await expect(service.checkEmailChange(admin, target, '   ')).resolves.toBeNull()
      await expect(service.checkEmailChange(admin, target, 'OLD@school.tj')).resolves.toBeNull()
      expect(prisma.user.findUnique).not.toHaveBeenCalled()
    })

    it('не настоящий адрес (мусор, служебный .local) → 400', async () => {
      await expect(service.checkEmailChange(admin, target, 'не-почта')).rejects.toThrow(BadRequestException)
      await expect(service.checkEmailChange(admin, target, 'st1@students.local')).rejects.toThrow(BadRequestException)
    })

    it('адрес занят другим человеком → 409; свой же адрес не считается занятым', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'someone-else' })
      await expect(service.checkEmailChange(admin, target, 'taken@school.tj')).rejects.toThrow(ConflictException)
      await expect(service.checkEmailChange(admin, target, 'taken@school.tj')).rejects.toThrow(/taken@school\.tj/)

      prisma.user.findUnique.mockResolvedValue({ id: 't1' })
      await expect(service.checkEmailChange(admin, target, 'mine@school.tj')).resolves.toBe('mine@school.tj')
    })

    it('свой email через карточку не меняют: только в настройках, с паролем и подтверждением', async () => {
      await expect(service.checkEmailChange(admin, { id: 'adm', email: 'adm@school.tj' }, 'other@school.tj')).rejects.toThrow(/в «Настройках»/)
    })
  })
})
