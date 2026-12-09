import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import bcrypt from 'bcryptjs'
import { createHash } from 'node:crypto'

import {
  EMAIL_CHANGE_TTL_HOURS,
  EmailChangeService,
  RESEND_COOLDOWN_SECONDS,
} from './email-change.service'
import type { MailService } from '../mail/mail.service'
import type { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { createPrismaMock, PrismaMock } from '../../test-utils/prisma-mock'

const HOUR = 60 * 60 * 1000
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

describe('EmailChangeService', () => {
  let prisma: PrismaMock
  let mail: { send: jest.Mock }
  let service: EmailChangeService

  const me = {
    id: 'u1',
    email: 'old@school.tj',
    fullName: 'Учитель Иванов',
    role: 'TEACHER',
    isActive: true,
    passwordHash: '',
  }
  const dto = { currentPassword: 'old-password-1', newEmail: 'New@School.TJ' }

  /** Живая заявка: письмо ушло `sentAgoSec` секунд назад. */
  const row = (patch: Record<string, unknown> = {}, sentAgoSec: number | null = 5) => ({
    id: 'c1',
    userId: 'u1',
    newEmail: 'new@school.tj',
    tokenHash: 'h',
    expiresAt: new Date(Date.now() + 20 * HOUR),
    usedAt: null,
    lastSentAt: sentAgoSec === null ? null : new Date(Date.now() - sentAgoSec * 1000),
    ...patch,
  })

  beforeEach(async () => {
    prisma = createPrismaMock()
    mail = { send: jest.fn().mockResolvedValue({ sent: true }) }
    const config = { get: (k: string) => (k === 'mail.appUrl' ? 'https://tahlilgar.cyou' : undefined) }
    service = new EmailChangeService(
      prisma as unknown as PrismaService,
      mail as unknown as MailService,
      config as unknown as ConfigService,
    )

    me.passwordHash = await bcrypt.hash('old-password-1', 4)
    // «Свой» пользователь находится по id, чужие адреса — по email (по умолчанию свободны).
    prisma.user.findUnique.mockImplementation(async ({ where }: { where: { id?: string; email?: string } }) =>
      where.id === 'u1' ? { ...me } : null,
    )
    prisma.emailChange.findUnique.mockResolvedValue(null)
    prisma.emailChange.updateMany.mockResolvedValue({ count: 1 })
    prisma.emailChange.create.mockResolvedValue({})
    prisma.emailChange.deleteMany.mockResolvedValue({ count: 1 })
  })

  describe('status', () => {
    it('без заявки: текущий email и pending = null', async () => {
      await expect(service.status('u1')).resolves.toEqual({ email: 'old@school.tj', pending: null })
    })

    it('с живой заявкой: адрес, срок и сколько секунд осталось до повтора', async () => {
      prisma.emailChange.findUnique.mockResolvedValue(row({}, 20))

      const res = await service.status('u1')

      expect(res.pending?.pendingEmail).toBe('new@school.tj')
      expect(res.pending?.resendAfter).toBeGreaterThan(RESEND_COOLDOWN_SECONDS - 22)
      expect(res.pending?.resendAfter).toBeLessThanOrEqual(RESEND_COOLDOWN_SECONDS - 19)
    })

    it('пауза прошла — resendAfter = 0; письмо не ушло (lastSentAt = null) — тоже 0', async () => {
      prisma.emailChange.findUnique.mockResolvedValue(row({}, 120))
      expect((await service.status('u1')).pending?.resendAfter).toBe(0)

      prisma.emailChange.findUnique.mockResolvedValue(row({}, null))
      expect((await service.status('u1')).pending?.resendAfter).toBe(0)
    })

    it('просроченная и подтверждённая заявки не показываются', async () => {
      prisma.emailChange.findUnique.mockResolvedValue(row({ expiresAt: new Date(Date.now() - 1000) }))
      expect((await service.status('u1')).pending).toBeNull()

      prisma.emailChange.findUnique.mockResolvedValue(row({ usedAt: new Date() }))
      expect((await service.status('u1')).pending).toBeNull()
    })

    it('отключённый пользователь → 401', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...me, isActive: false })
      await expect(service.status('u1')).rejects.toThrow(UnauthorizedException)
    })
  })

  describe('request — новая почта и пароль', () => {
    it('письмо уходит на НОВЫЙ адрес (в нижнем регистре), а email аккаунта пока не меняется', async () => {
      const res = await service.request('u1', dto)

      expect(res).toMatchObject({ sent: true, pendingEmail: 'new@school.tj', resendAfter: RESEND_COOLDOWN_SECONDS })
      expect(prisma.user.update).not.toHaveBeenCalled()

      const msg = mail.send.mock.calls[0][0]
      expect(msg.to).toBe('new@school.tj')
      expect(msg.text).toContain('new@school.tj')
      expect(msg.text).toContain('https://tahlilgar.cyou/confirm-email?token=')
      expect(msg.html).toContain('Подтвердить почту')
    })

    it('в базу идёт только sha256 токена; ссылка живёт 24 часа', async () => {
      const before = Date.now()
      await service.request('u1', dto)

      const token = /token=([A-Za-z0-9_-]{43})/.exec(mail.send.mock.calls[0][0].text)![1]
      const data = prisma.emailChange.updateMany.mock.calls[0][0].data
      expect(data.tokenHash).toBe(sha(token))
      expect(JSON.stringify(data)).not.toContain(token)
      expect(data.newEmail).toBe('new@school.tj')
      expect(data.expiresAt.getTime() - before).toBeGreaterThanOrEqual(EMAIL_CHANGE_TTL_HOURS * HOUR - 50)
      expect(data.expiresAt.getTime() - before).toBeLessThan(EMAIL_CHANGE_TTL_HOURS * HOUR + 5000)
    })

    it('первая заявка пользователя создаётся (обновлять было нечего)', async () => {
      prisma.emailChange.updateMany.mockResolvedValue({ count: 0 })
      prisma.emailChange.findUnique.mockResolvedValue(null)

      const res = await service.request('u1', dto)

      expect(res.sent).toBe(true)
      expect(prisma.emailChange.create.mock.calls[0][0].data).toMatchObject({ userId: 'u1', newEmail: 'new@school.tj' })
    })

    it('неверный текущий пароль → 400 (не 401), письмо не уходит', async () => {
      await expect(service.request('u1', { ...dto, currentPassword: 'wrong' })).rejects.toThrow(BadRequestException)
      expect(mail.send).not.toHaveBeenCalled()
      expect(prisma.emailChange.updateMany).not.toHaveBeenCalled()
    })

    it('не настоящий адрес (служебный .local, мусор) → 400', async () => {
      await expect(service.request('u1', { ...dto, newEmail: 'st1@students.local' })).rejects.toThrow(/настоящий email/)
      await expect(service.request('u1', { ...dto, newEmail: 'не-почта' })).rejects.toThrow(/настоящий email/)
      expect(mail.send).not.toHaveBeenCalled()
    })

    it('тот же email → 400; чужой занятый → 409', async () => {
      await expect(service.request('u1', { ...dto, newEmail: 'OLD@school.tj' })).rejects.toThrow(/уже ваш/)

      prisma.user.findUnique.mockImplementation(async ({ where }: { where: { id?: string } }) =>
        where.id === 'u1' ? { ...me } : { id: 'someone' },
      )
      await expect(service.request('u1', dto)).rejects.toThrow(ConflictException)
      expect(mail.send).not.toHaveBeenCalled()
    })

    it('ученик → 400 с подсказкой про ссылку; демо-аккаунт → 403', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...me, role: 'STUDENT' })
      await expect(service.request('u1', dto)).rejects.toThrow(/личной ссылке/)

      await expect(service.request('u1', dto, { isDemo: true })).rejects.toThrow(ForbiddenException)
      expect(mail.send).not.toHaveBeenCalled()
    })

    it('пауза не прошла: 429, retryAfter в секундах, второе письмо не уходит', async () => {
      prisma.emailChange.updateMany.mockResolvedValue({ count: 0 })
      prisma.emailChange.findUnique.mockResolvedValue(row({}, 10))

      const err = await service.request('u1', dto).catch((e) => e)

      expect(err).toBeInstanceOf(HttpException)
      expect(err.getStatus()).toBe(429)
      const body = err.getResponse() as { code: string; retryAfter: number; message: string }
      expect(body.code).toBe('RESEND_TOO_SOON')
      expect(body.retryAfter).toBeGreaterThan(45)
      expect(body.retryAfter).toBeLessThanOrEqual(50)
      expect(body.message).toContain(`${body.retryAfter} сек`)
      expect(mail.send).not.toHaveBeenCalled()
    })

    it('«окно отправки» занимается запросом, который сам проверяет паузу и пропускает уже подтверждённую заявку', async () => {
      await service.request('u1', dto)

      const where = prisma.emailChange.updateMany.mock.calls[0][0].where
      expect(where.userId).toBe('u1')
      expect(where.OR).toEqual(
        expect.arrayContaining([
          { lastSentAt: null },
          { lastSentAt: { lte: expect.any(Date) } },
          { usedAt: { not: null } },
        ]),
      )
      const cutoff = where.OR.find((c: { lastSentAt?: { lte?: Date } }) => c.lastSentAt?.lte).lastSentAt.lte as Date
      expect(Date.now() - cutoff.getTime()).toBeGreaterThanOrEqual(RESEND_COOLDOWN_SECONDS * 1000 - 50)
    })

    it('письмо не ушло (почта не настроена): заявка остаётся, причина в ответе, повторить можно сразу', async () => {
      mail.send.mockResolvedValue({ sent: false, reason: 'NOT_CONFIGURED' })

      const res = await service.request('u1', dto)

      expect(res).toMatchObject({ sent: false, reason: 'NOT_CONFIGURED', pendingEmail: 'new@school.tj', resendAfter: 0 })
      // второй updateMany освобождает окно: lastSentAt = null
      const release = prisma.emailChange.updateMany.mock.calls[1][0]
      expect(release.data).toEqual({ lastSentAt: null })
      expect(release.where.userId).toBe('u1')
    })

    it('сбой почтового сервиса (исключение) не роняет запрос: NETWORK', async () => {
      mail.send.mockRejectedValue(new Error('boom'))
      await expect(service.request('u1', dto)).resolves.toMatchObject({ sent: false, reason: 'NETWORK' })
    })
  })

  describe('resend — отправить ещё раз', () => {
    it('шлёт новое письмо на тот же адрес и начинает новую паузу', async () => {
      prisma.emailChange.findUnique.mockResolvedValue(row({}, 120))

      const res = await service.resend('u1')

      expect(res).toMatchObject({ sent: true, pendingEmail: 'new@school.tj', resendAfter: RESEND_COOLDOWN_SECONDS })
      expect(mail.send.mock.calls[0][0].to).toBe('new@school.tj')
      // новая ссылка: хеш в базе обновлён, а прежняя ссылка перестаёт работать
      const data = prisma.emailChange.updateMany.mock.calls[0][0].data
      const token = /token=([A-Za-z0-9_-]{43})/.exec(mail.send.mock.calls[0][0].text)![1]
      expect(data.tokenHash).toBe(sha(token))
      expect(data.usedAt).toBeNull()
    })

    it('слишком рано → 429 с retryAfter, письмо не уходит', async () => {
      prisma.emailChange.updateMany.mockResolvedValue({ count: 0 })
      prisma.emailChange.findUnique.mockResolvedValue(row({}, 30))

      const err = await service.resend('u1').catch((e) => e)

      expect(err.getStatus()).toBe(429)
      expect((err.getResponse() as { retryAfter: number }).retryAfter).toBeGreaterThan(25)
      expect(mail.send).not.toHaveBeenCalled()
    })

    it('нечего повторять (нет заявки, просрочена, уже подтверждена) → 400', async () => {
      await expect(service.resend('u1')).rejects.toThrow(/Нет смены почты/)

      prisma.emailChange.findUnique.mockResolvedValue(row({ expiresAt: new Date(Date.now() - 1000) }))
      await expect(service.resend('u1')).rejects.toThrow(BadRequestException)

      prisma.emailChange.findUnique.mockResolvedValue(row({ usedAt: new Date() }))
      await expect(service.resend('u1')).rejects.toThrow(BadRequestException)
      expect(mail.send).not.toHaveBeenCalled()
    })

    it('адрес мог занять другой человек: 409, заявка удаляется, письмо не уходит', async () => {
      prisma.emailChange.findUnique.mockResolvedValue(row({}, 120))
      prisma.user.findUnique.mockImplementation(async ({ where }: { where: { id?: string } }) =>
        where.id === 'u1' ? { ...me } : { id: 'someone' },
      )

      await expect(service.resend('u1')).rejects.toThrow(ConflictException)
      expect(prisma.emailChange.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } })
      expect(mail.send).not.toHaveBeenCalled()
    })

    it('работает только со своей заявкой: адрес берётся из базы по id из токена, а не из запроса', async () => {
      prisma.emailChange.findUnique.mockResolvedValue(row({}, 120))
      await service.resend('u1')

      expect(prisma.emailChange.findUnique.mock.calls[0][0]).toEqual({ where: { userId: 'u1' } })
      expect(prisma.emailChange.updateMany.mock.calls[0][0].where.userId).toBe('u1')
    })

    it('демо-аккаунт → 403', async () => {
      await expect(service.resend('u1', { isDemo: true })).rejects.toThrow(ForbiddenException)
    })

    it('письмо не ушло: sent=false, окно освобождено', async () => {
      prisma.emailChange.findUnique.mockResolvedValue(row({}, 120))
      mail.send.mockResolvedValue({ sent: false, reason: 'REJECTED', detail: 'domain not verified' })

      const res = await service.resend('u1')

      expect(res).toMatchObject({ sent: false, reason: 'REJECTED', detail: 'domain not verified', resendAfter: 0 })
      expect(prisma.emailChange.updateMany.mock.calls[1][0].data).toEqual({ lastSentAt: null })
    })
  })

  describe('inspect — проверка ссылки', () => {
    const found = (patch: Record<string, unknown> = {}) =>
      prisma.emailChange.findUnique.mockResolvedValue({ ...row(), user: { isActive: true }, ...patch })

    it('живая ссылка: адрес замаскирован, чтобы не светить его всем, у кого есть ссылка', async () => {
      found()
      const res = await service.inspect('tok-0123456789')

      expect(res).toMatchObject({ valid: true, email: 'ne***@school.tj' })
      expect(prisma.emailChange.findUnique.mock.calls[0][0].where).toEqual({ tokenHash: sha('tok-0123456789') })
    })

    it.each([
      ['нет такой ссылки', null, 'INVALID'],
      ['уже использована', { usedAt: new Date() }, 'USED'],
      ['просрочена', { expiresAt: new Date(Date.now() - 1000) }, 'EXPIRED'],
      ['пользователь отключён', { user: { isActive: false } }, 'INVALID'],
    ] as const)('%s → %s', async (_n, patch, reason) => {
      if (patch === null) prisma.emailChange.findUnique.mockResolvedValue(null)
      else found(patch as Record<string, unknown>)
      await expect(service.inspect('tok-0123456789')).resolves.toEqual({ valid: false, reason })
    })
  })

  describe('confirm — нажали «Подтвердить»', () => {
    const found = (patch: Record<string, unknown> = {}) =>
      prisma.emailChange.findUnique.mockResolvedValue({ ...row(), user: { isActive: true }, ...patch })

    it('меняет email аккаунта на подтверждённый и гасит ссылку', async () => {
      found()
      prisma.user.findUnique.mockResolvedValue(null)
      prisma.user.update.mockResolvedValue({})

      await expect(service.confirm('tok-0123456789')).resolves.toEqual({ ok: true, email: 'new@school.tj' })

      expect(prisma.emailChange.updateMany.mock.calls[0][0].where).toMatchObject({ id: 'c1', usedAt: null })
      expect(prisma.emailChange.updateMany.mock.calls[0][0].data.usedAt).toBeInstanceOf(Date)
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { email: 'new@school.tj' } })
    })

    it.each([
      ['нет такой ссылки', null],
      ['использована', { usedAt: new Date() }],
      ['просрочена', { expiresAt: new Date(Date.now() - 1000) }],
      ['пользователь отключён', { user: { isActive: false } }],
    ] as const)('%s → 400, email не меняется', async (_n, patch) => {
      if (patch === null) prisma.emailChange.findUnique.mockResolvedValue(null)
      else found(patch as Record<string, unknown>)

      await expect(service.confirm('tok-0123456789')).rejects.toThrow(BadRequestException)
      expect(prisma.user.update).not.toHaveBeenCalled()
    })

    it('двойной клик: вторая попытка не гасит ссылку (count = 0) и ничего не меняет', async () => {
      found()
      prisma.emailChange.updateMany.mockResolvedValue({ count: 0 })

      await expect(service.confirm('tok-0123456789')).rejects.toThrow(BadRequestException)
      expect(prisma.user.update).not.toHaveBeenCalled()
    })

    it('адрес успели занять → 409, email не меняется', async () => {
      found()
      prisma.user.findUnique.mockResolvedValue({ id: 'someone-else' })

      await expect(service.confirm('tok-0123456789')).rejects.toThrow(ConflictException)
      expect(prisma.user.update).not.toHaveBeenCalled()
    })
  })
})
