import { BadRequestException, HttpException, HttpStatus, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import type { PasswordTokenPurpose, Prisma } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { createHash, randomBytes } from 'node:crypto'

import { PrismaService } from '../../infrastructure/prisma/prisma.service'

/** Сколько часов живёт ссылка-приглашение и ссылка сброса пароля. */
export const INVITE_TTL_HOURS = 48
export const RESET_TTL_HOURS = 2
export const MIN_PASSWORD_LENGTH = 8
/** Пауза между письмами одному человеку (кнопка «Отправить ещё раз»). */
export const SEND_COOLDOWN_SECONDS = 60

const HOUR_MS = 60 * 60 * 1000

/** Всё, что нужно токенам от базы: обычный клиент или клиент внутри транзакции. */
type TokenDb = Pick<Prisma.TransactionClient, 'passwordToken'>

/** Письмо этому человеку только что уходило: 429 и через сколько секунд можно повторить. */
export function resendTooSoon(wait: number): HttpException {
  return new HttpException(
    { message: `Письмо уже отправлено. Подождите ${wait} сек. перед повтором.`, code: 'RESEND_TOO_SOON', retryAfter: wait },
    HttpStatus.TOO_MANY_REQUESTS,
  )
}
const INVALID_LINK = 'Ссылка недействительна или устарела. Запросите новую.'

const TTL_HOURS: Record<PasswordTokenPurpose, number> = {
  INVITE: INVITE_TTL_HOURS,
  RESET: RESET_TTL_HOURS,
}

/** Настоящий email, на который можно писать (ученические логины @students.local — нет). */
export function isRealEmail(email?: string | null): email is string {
  if (!email) return false
  // Служебные адреса, которые система придумывает сама (@students.local, @kindergarten.local,
  // @no-email.local), заканчиваются на .local — письмом их не достать.
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && !email.toLowerCase().endsWith('.local')
}

/** «ab***@gmail.com» — подтверждаем человеку, чей это аккаунт, не раскрывая адрес целиком. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@')
  if (!domain) return '***'
  return `${local.slice(0, Math.min(2, Math.max(1, local.length - 1)))}***@${domain}`
}

export type TokenInspection =
  | { valid: true; purpose: PasswordTokenPurpose; email: string; expiresAt: Date }
  | { valid: false; reason: 'INVALID' | 'EXPIRED' | 'USED' }

/**
 * Одноразовые ссылки «задать пароль» (приглашение и сброс). В базе лежит
 * только sha256 токена, сам токен знает лишь получатель письма.
 */
@Injectable()
export class PasswordTokensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  hash(token: string): string {
    return createHash('sha256').update(token).digest('hex')
  }

  link(token: string): string {
    const base = this.config.get<string>('mail.appUrl') || 'https://tahlilgar.cyou'
    return `${base}/set-password?token=${encodeURIComponent(token)}`
  }

  /**
   * Выдать новый токен. Прежние неиспользованные токены этого пользователя
   * гасим: действует только последняя ссылка.
   *
   * С `cooldownSeconds` выдача ещё и держит паузу между письмами одному человеку — атомарно:
   * запросы на одного пользователя встают в очередь на его строке в базе, поэтому из пачки
   * одновременных нажатий «ещё раз» проходит одно, остальные получают 429 (`retryAfter`).
   */
  async issue(userId: string, purpose: PasswordTokenPurpose, opts?: { cooldownSeconds?: number }) {
    const seconds = opts?.cooldownSeconds
    if (seconds === undefined) return this.create(this.prisma, userId, purpose)

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
      const wait = await this.waitLeft(tx, userId, seconds)
      if (wait > 0) throw resendTooSoon(wait)
      return this.create(tx, userId, purpose)
    })
  }

  private async create(db: TokenDb, userId: string, purpose: PasswordTokenPurpose) {
    const now = new Date()
    const hours = TTL_HOURS[purpose]
    const token = randomBytes(32).toString('base64url')

    await db.passwordToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: now },
    })
    await db.passwordToken.create({
      data: {
        userId,
        purpose,
        tokenHash: this.hash(token),
        expiresAt: new Date(now.getTime() + hours * HOUR_MS),
      },
    })
    return { token, link: this.link(token), hours }
  }

  /** Не слали ли ссылку этому пользователю совсем недавно (защита от спама на чужую почту). */
  async hasRecent(userId: string, purpose: PasswordTokenPurpose, seconds = 60): Promise<boolean> {
    const n = await this.prisma.passwordToken.count({
      where: { userId, purpose, createdAt: { gt: new Date(Date.now() - seconds * 1000) } },
    })
    return n > 0
  }

  /**
   * Через сколько секунд человеку можно слать ссылку снова (0 — сразу): считаем от самой свежей выданной ссылки.
   * Нужна кнопке «Отправить ещё раз», чтобы письма не шли одно за другим.
   */
  async cooldownLeft(userId: string, seconds = SEND_COOLDOWN_SECONDS): Promise<number> {
    return this.waitLeft(this.prisma, userId, seconds)
  }

  private async waitLeft(db: TokenDb, userId: string, seconds: number): Promise<number> {
    const latest = await db.passwordToken.findFirst({
      where: { userId, createdAt: { gt: new Date(Date.now() - seconds * 1000) } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })
    if (!latest) return 0
    return Math.max(1, Math.ceil((latest.createdAt.getTime() + seconds * 1000 - Date.now()) / 1000))
  }

  /** Письмо не ушло: ссылку никто не получил. Убираем её, чтобы повторная отправка не ждала паузу. */
  async discard(token: string): Promise<void> {
    try {
      await this.prisma.passwordToken.deleteMany({ where: { tokenHash: this.hash(token) } })
    } catch {
      // не вышло убрать — повтор просто подождёт минуту
    }
  }

  /** Проверка ссылки до ввода пароля: чтобы страница сразу сказала, что ссылка мертва. */
  async inspect(token: string): Promise<TokenInspection> {
    const row = await this.prisma.passwordToken.findUnique({
      where: { tokenHash: this.hash(token) },
      include: { user: { select: { email: true, isActive: true } } },
    })
    if (!row || !row.user.isActive) return { valid: false, reason: 'INVALID' }
    if (row.usedAt) return { valid: false, reason: 'USED' }
    if (row.expiresAt.getTime() <= Date.now()) return { valid: false, reason: 'EXPIRED' }
    return {
      valid: true,
      purpose: row.purpose,
      email: maskEmail(row.user.email),
      expiresAt: row.expiresAt,
    }
  }

  /**
   * Задать пароль по токену. Токен одноразовый: погашается атомарно (двойной
   * клик или гонка не пройдут). После смены пароля гасим остальные ссылки и
   * отзываем все сессии пользователя.
   */
  async consume(token: string, password: string): Promise<{ ok: true }> {
    if (!password || password.length < MIN_PASSWORD_LENGTH) {
      throw new BadRequestException(`Пароль минимум ${MIN_PASSWORD_LENGTH} символов`)
    }
    const now = new Date()
    const row = await this.prisma.passwordToken.findUnique({
      where: { tokenHash: this.hash(token) },
      include: { user: { select: { isActive: true } } },
    })
    if (!row || !row.user.isActive || row.usedAt || row.expiresAt.getTime() <= now.getTime()) {
      throw new BadRequestException(INVALID_LINK)
    }

    const passwordHash = await bcrypt.hash(password, 10)
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.passwordToken.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      })
      if (claimed.count !== 1) throw new BadRequestException(INVALID_LINK)

      await tx.user.update({ where: { id: row.userId }, data: { passwordHash } })
      await tx.passwordToken.updateMany({ where: { userId: row.userId, usedAt: null }, data: { usedAt: now } })
      await tx.refreshToken.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: now } })
    })
    return { ok: true }
  }
}
