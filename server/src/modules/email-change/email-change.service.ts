import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import bcrypt from 'bcryptjs'
import { createHash, randomBytes } from 'node:crypto'

import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { MailService, type MailResult } from '../mail/mail.service'
import { emailChangeEmail } from '../mail/mail-templates'
import { isRealEmail, maskEmail } from '../password-tokens/password-tokens.service'

/** Сколько часов живёт ссылка «подтвердить новую почту». */
export const EMAIL_CHANGE_TTL_HOURS = 24
/** Пауза между письмами одному человеку: нельзя слать подряд и заспамить чужую почту. */
export const RESEND_COOLDOWN_SECONDS = 60

const HOUR_MS = 60 * 60 * 1000
const INVALID_LINK = 'Ссылка недействительна или устарела. Отправьте письмо ещё раз в настройках.'
const NO_PENDING = 'Нет смены почты, которую нужно подтвердить. Укажите новый email.'

/** Почему письмо не ушло: почта не настроена, провайдер отклонил, нет связи. */
export type MailFailure = Extract<MailResult, { sent: false }>['reason']

/** Ожидающая смена почты — только для самого владельца аккаунта, поэтому адрес показываем целиком. */
export interface EmailChangeState {
  pendingEmail: string
  expiresAt: Date
  /** Через сколько секунд можно отправить письмо ещё раз (0 — сразу). */
  resendAfter: number
}

export type EmailChangeResult = EmailChangeState &
  ({ sent: true } | { sent: false; reason: MailFailure; detail?: string })

export type EmailChangeInspection =
  | { valid: true; email: string; expiresAt: Date }
  | { valid: false; reason: 'INVALID' | 'EXPIRED' | 'USED' }

interface Row {
  newEmail: string
  expiresAt: Date
  usedAt: Date | null
  lastSentAt: Date | null
}

/**
 * Смена своего email (он же логин) с подтверждением письмом. Почта меняется только после
 * нажатия на ссылку в письме на НОВЫЙ адрес: опечатка не запрёт человека, а чужую почту
 * нельзя привязать к аккаунту. Повторная отправка — только для себя и не чаще раза в минуту.
 */
@Injectable()
export class EmailChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  hash(token: string): string {
    return createHash('sha256').update(token).digest('hex')
  }

  link(token: string): string {
    const base = this.config.get<string>('mail.appUrl') || 'https://tahlilgar.cyou'
    return `${base}/confirm-email?token=${encodeURIComponent(token)}`
  }

  /** Текущий логин и ожидающая смена (если есть): по этому форма настроек знает, что показать. */
  async status(userId: string): Promise<{ email: string; pending: EmailChangeState | null }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true, isActive: true } })
    if (!user || !user.isActive) throw new UnauthorizedException('Пользователь не найден')
    const row = await this.prisma.emailChange.findUnique({ where: { userId } })
    return { email: user.email, pending: row && this.isLive(row) ? this.state(row) : null }
  }

  /** Шаг 1: человек указал новый email и текущий пароль — шлём письмо на НОВЫЙ адрес, почта пока прежняя. */
  async request(
    userId: string,
    dto: { currentPassword: string; newEmail: string },
    opts: { isDemo?: boolean } = {},
  ): Promise<EmailChangeResult> {
    if (opts.isDemo) {
      throw new ForbiddenException('Демо-режим: изменение данных отключено. Зарегистрируйтесь для полного доступа.')
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } })
    if (!user || !user.isActive) throw new UnauthorizedException('Пользователь не найден')
    if (user.role === 'STUDENT') {
      throw new BadRequestException('У учеников нет логина: они входят по личной ссылке')
    }
    // Неверный пароль — 400, а не 401: иначе клиент решит, что сессия умерла, и выбросит из системы.
    if (!(await bcrypt.compare(dto.currentPassword, user.passwordHash))) {
      throw new BadRequestException('Текущий пароль неверный')
    }
    const email = (dto.newEmail ?? '').trim().toLowerCase()
    if (!isRealEmail(email)) throw new BadRequestException('Укажите настоящий email')
    if (email === user.email) throw new BadRequestException('Это уже ваш email')
    if (await this.prisma.user.findUnique({ where: { email } })) {
      throw new ConflictException('Этот email уже занят')
    }

    return this.send(user, email)
  }

  /** Отправить то же письмо ещё раз (новой ссылкой; прежняя перестаёт работать). Только для себя. */
  async resend(userId: string, opts: { isDemo?: boolean } = {}): Promise<EmailChangeResult> {
    if (opts.isDemo) {
      throw new ForbiddenException('Демо-режим: изменение данных отключено. Зарегистрируйтесь для полного доступа.')
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } })
    if (!user || !user.isActive) throw new UnauthorizedException('Пользователь не найден')
    const row = await this.prisma.emailChange.findUnique({ where: { userId } })
    if (!row || !this.isLive(row)) throw new BadRequestException(NO_PENDING)
    // Пока письмо лежало в ящике, этот адрес мог занять кто-то другой.
    if (await this.prisma.user.findUnique({ where: { email: row.newEmail } })) {
      await this.prisma.emailChange.deleteMany({ where: { userId } })
      throw new ConflictException('Этот email уже занят. Укажите другой.')
    }
    return this.send(user, row.newEmail)
  }

  /**
   * Занять «окно отправки» и отправить письмо. Окно занимается атомарным запросом ДО отправки:
   * двойной клик или две вкладки не отправят два письма. Не ушло — окно освобождается, повторить можно сразу.
   */
  private async send(user: { id: string; fullName: string }, newEmail: string): Promise<EmailChangeResult> {
    const now = new Date()
    const token = randomBytes(32).toString('base64url')
    const data = {
      newEmail,
      tokenHash: this.hash(token),
      expiresAt: new Date(now.getTime() + EMAIL_CHANGE_TTL_HOURS * HOUR_MS),
      usedAt: null,
      lastSentAt: now,
    }

    const claimed = await this.prisma.emailChange.updateMany({
      where: {
        userId: user.id,
        OR: [
          { lastSentAt: null },
          { lastSentAt: { lte: new Date(now.getTime() - RESEND_COOLDOWN_SECONDS * 1000) } },
          // Прошлая смена уже подтверждена — пауза относится к письму, которого больше нет.
          { usedAt: { not: null } },
        ],
      },
      data,
    })
    if (claimed.count !== 1) {
      const row = await this.prisma.emailChange.findUnique({ where: { userId: user.id } })
      if (row) throw this.tooSoon(row)
      try {
        await this.prisma.emailChange.create({ data: { userId: user.id, ...data } })
      } catch {
        // параллельный запрос успел создать заявку раньше
        const again = await this.prisma.emailChange.findUnique({ where: { userId: user.id } })
        throw again ? this.tooSoon(again) : new HttpException('Повторите через несколько секунд', HttpStatus.TOO_MANY_REQUESTS)
      }
    }

    let result: MailResult
    try {
      result = await this.mail.send({
        to: newEmail,
        ...emailChangeEmail({ name: user.fullName, link: this.link(token), hours: EMAIL_CHANGE_TTL_HOURS, newEmail }),
      })
    } catch {
      result = { sent: false, reason: 'NETWORK' }
    }

    const state = { pendingEmail: newEmail, expiresAt: data.expiresAt }
    if (result.sent) return { ...state, resendAfter: RESEND_COOLDOWN_SECONDS, sent: true }

    await this.prisma.emailChange.updateMany({ where: { userId: user.id, tokenHash: data.tokenHash }, data: { lastSentAt: null } })
    return { ...state, resendAfter: 0, sent: false, reason: result.reason, detail: result.detail }
  }

  /** Проверка ссылки до нажатия «Подтвердить»: страница сразу скажет, что ссылка мертва. */
  async inspect(token: string): Promise<EmailChangeInspection> {
    const row = await this.prisma.emailChange.findUnique({
      where: { tokenHash: this.hash(token) },
      include: { user: { select: { isActive: true } } },
    })
    if (!row || !row.user.isActive) return { valid: false, reason: 'INVALID' }
    if (row.usedAt) return { valid: false, reason: 'USED' }
    if (row.expiresAt.getTime() <= Date.now()) return { valid: false, reason: 'EXPIRED' }
    return { valid: true, email: maskEmail(row.newEmail), expiresAt: row.expiresAt }
  }

  /** Шаг 2: человек нажал на ссылку из письма — почта (логин) меняется. Ссылка одноразовая. */
  async confirm(token: string): Promise<{ ok: true; email: string }> {
    const now = new Date()
    const row = await this.prisma.emailChange.findUnique({
      where: { tokenHash: this.hash(token) },
      include: { user: { select: { isActive: true } } },
    })
    if (!row || !row.user.isActive || row.usedAt || row.expiresAt.getTime() <= now.getTime()) {
      throw new BadRequestException(INVALID_LINK)
    }

    await this.prisma.$transaction(async (tx) => {
      // Гасим ссылку атомарно: двойной клик или гонка не пройдут.
      const claimed = await tx.emailChange.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      })
      if (claimed.count !== 1) throw new BadRequestException(INVALID_LINK)

      const taken = await tx.user.findUnique({ where: { email: row.newEmail }, select: { id: true } })
      if (taken && taken.id !== row.userId) throw new ConflictException('Этот email уже занят')

      await tx.user.update({ where: { id: row.userId }, data: { email: row.newEmail } })
    })
    return { ok: true, email: row.newEmail }
  }

  private isLive(row: Row): boolean {
    return !row.usedAt && row.expiresAt.getTime() > Date.now()
  }

  private remaining(row: Row): number {
    if (!row.lastSentAt || row.usedAt) return 0
    const left = row.lastSentAt.getTime() + RESEND_COOLDOWN_SECONDS * 1000 - Date.now()
    return Math.max(0, Math.ceil(left / 1000))
  }

  private state(row: Row): EmailChangeState {
    return { pendingEmail: row.newEmail, expiresAt: row.expiresAt, resendAfter: this.remaining(row) }
  }

  private tooSoon(row: Row): HttpException {
    const seconds = Math.max(1, this.remaining(row))
    return new HttpException(
      { message: `Письмо уже отправлено. Подождите ${seconds} сек. перед повтором.`, code: 'RESEND_TOO_SOON', retryAfter: seconds },
      HttpStatus.TOO_MANY_REQUESTS,
    )
  }
}
