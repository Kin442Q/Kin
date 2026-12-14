import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import type { ParentRelation, ParentSmsStatus } from '@prisma/client'
import bcrypt from 'bcryptjs'

import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import type { AuthUser } from '../../common/types/jwt-payload'
import { readablePassword } from '../../common/random-password'
import { maskPhone, normalizeTjPhone } from '../../common/phone'
import { ClassAccessService } from '../class-access/class-access.service'
import { SmsService } from '../push/sms.service'
import { parentAccessSms } from './parent-sms.text'

/** Не чаще раза в минуту на номер. */
export const SMS_COOLDOWN_SECONDS = 60
/** Не больше 5 SMS в сутки на номер. */
export const SMS_DAILY_LIMIT = 5
const DAY_MS = 24 * 60 * 60 * 1000

/** Почему доступ не выдан. Экран переводит коды на язык интерфейса; `message` — запасной русский текст. */
export type ParentSmsFailReason = 'NOT_CONFIGURED' | 'REJECTED' | 'NETWORK' | 'SAVE_FAILED'

export const FAIL_MESSAGES: Record<ParentSmsFailReason, string> = {
  NOT_CONFIGURED: 'SMS пока не подключены. Пароль родителя не менялся.',
  REJECTED: 'SMS-оператор не принял сообщение (проверьте номер). Пароль родителя не менялся.',
  NETWORK: 'Не удалось связаться с SMS-оператором. Пароль родителя не менялся — попробуйте позже.',
  SAVE_FAILED:
    'SMS ушло, но пароль не удалось сохранить, поэтому он не заработает. Нажмите кнопку ещё раз — придёт новый пароль.',
}

/** Ответ на нажатие. Пароля здесь нет и не бывает: его знает только получатель SMS. */
export interface ParentAccessResult {
  sent: boolean
  relation: ParentRelation
  /** Номер, на который ушло (или не ушло) SMS: «+992XXXXXXXXX». */
  phone: string
  at: string
  /** Аккаунт родителя создан этим нажатием (а не найден). */
  created?: boolean
  reason?: ParentSmsFailReason
  message?: string
}

export interface ParentAccessStatus {
  relation: ParentRelation
  /** Имя из карточки (может быть пустым). */
  name: string | null
  /** Номер из карточки в виде +992…; null — номера нет или он не таджикский. */
  phone: string | null
  /** Номер из карточки как введён, если он есть, но не распознан. */
  rawPhone: string | null
  /** Аккаунт родителя с этим номером уже есть. */
  hasAccount: boolean
  /** Родитель уже заходил в систему. */
  loggedIn: boolean
  /** Последнее нажатие, чем закончилось. */
  last: null | { at: string; ok: boolean; reason: ParentSmsFailReason | null; by: string | null }
  /** Через сколько секунд кнопку можно нажать снова (0 — сразу). */
  retryAfter: number
  /** true — сегодняшний лимит исчерпан (retryAfter тогда большой). */
  dailyLimitReached: boolean
}

interface StudentRow {
  id: string
  firstName: string
  lastName: string
  status: string
  groupId: string
  kindergartenId: string | null
  motherName: string | null
  motherPhone: string | null
  fatherName: string | null
  fatherPhone: string | null
}

interface ParentRow {
  id: string
  email: string
  phone: string | null
  isActive: boolean
  lastLoginAt: Date | null
}

const RELATION_WORD: Record<ParentRelation, string> = { MOTHER: 'мамы', FATHER: 'папы' }
const RELATION_TITLE: Record<ParentRelation, string> = { MOTHER: 'Мама', FATHER: 'Папа' }

/** Служебный логин-адрес аккаунта, который создаёт эта кнопка. Вводить его не нужно: вход по номеру. */
export function parentSmsEmail(studentId: string, relation: ParentRelation): string {
  return `parent-sms-${relation.toLowerCase()}-${studentId}@parents.local`.toLowerCase()
}

/** В поле есть что-то кроме заготовки «+992 »: человек ввёл номер, но он неверный. */
function hasDigits(raw: string): boolean {
  return raw.replace(/\D/g, '').length > 3
}

function tooMany(code: 'SMS_TOO_SOON' | 'SMS_DAILY_LIMIT', message: string, retryAfter: number): HttpException {
  return new HttpException({ message, code, retryAfter }, HttpStatus.TOO_MANY_REQUESTS)
}

/**
 * Доступ родителю по SMS.
 *
 * Директор, админ или учитель класса нажимает «Дать доступ» рядом с номером мамы или папы. Система сама создаёт
 * пароль и отправляет на номер из карточки SMS с логином (номер телефона) и паролем. Никто из персонала пароля
 * не видит и не вводит: в ответе API его нет, в базе только хеш, в журнале только факт нажатия.
 *
 * Порядок строго такой: проверки → SMS → смена пароля. Не ушло SMS (провайдер не подключён, отказ, нет связи) —
 * пароль родителя не меняется, человек видит причину. Каждое нажатие даёт НОВЫЙ пароль, старый перестаёт работать.
 *
 * Один аккаунт — один ребёнок (User.childId). Если один номер у родителя двух детей, у него два аккаунта с одним
 * логином и разными паролями; вход по телефону находит нужный по паролю.
 */
@Injectable()
export class ParentSmsService {
  private readonly logger = new Logger(ParentSmsService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly sms: SmsService,
    private readonly classAccess: ClassAccessService,
  ) {}

  // ───────────────────────────── состояние ─────────────────────────────

  async status(actor: AuthUser, studentId: string): Promise<{ studentId: string; configured: boolean; items: ParentAccessStatus[] }> {
    const student = await this.loadStudent(actor, studentId)
    const parents = await this.parentsOf(student)
    const log = await this.prisma.parentSmsAccess.findMany({
      where: { studentId: student.id, status: { not: 'PENDING' } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: { actor: { select: { fullName: true } } },
    })

    const items: ParentAccessStatus[] = []
    for (const relation of ['MOTHER', 'FATHER'] as const) {
      const rawPhone = this.rawPhone(student, relation)
      const phone = normalizeTjPhone(rawPhone)
      const account = phone ? parents.find((p) => normalizeTjPhone(p.phone) === phone) : undefined
      const lastRow = log.find((r) => r.relation === relation)
      const wait = phone ? await this.waitFor(this.prisma, phone) : { retryAfter: 0, daily: false }
      items.push({
        relation,
        name: (relation === 'MOTHER' ? student.motherName : student.fatherName)?.trim() || null,
        phone,
        rawPhone: !phone && rawPhone && hasDigits(rawPhone) ? rawPhone.trim() : null,
        hasAccount: !!account,
        loggedIn: !!account?.lastLoginAt,
        last: lastRow
          ? {
              at: lastRow.createdAt.toISOString(),
              ok: lastRow.status === 'SENT' && !lastRow.failReason,
              reason: (lastRow.failReason as ParentSmsFailReason | null) ?? null,
              by: lastRow.actor?.fullName ?? null,
            }
          : null,
        retryAfter: wait.retryAfter,
        dailyLimitReached: wait.daily,
      })
    }
    return { studentId: student.id, configured: this.sms.isConfigured(), items }
  }

  // ───────────────────────────── выдача доступа ─────────────────────────────

  async give(actor: AuthUser, studentId: string, relation: ParentRelation): Promise<ParentAccessResult> {
    const student = await this.loadStudent(actor, studentId)
    if (student.status !== 'ACTIVE') {
      throw new BadRequestException('Доступ можно выдать только действующему ученику')
    }
    const raw = this.rawPhone(student, relation)
    const phone = normalizeTjPhone(raw)
    if (!phone) {
      throw new BadRequestException(
        raw && hasDigits(raw)
          ? `Номер ${RELATION_WORD[relation]} указан неверно: нужен номер Таджикистана вида +992 XX XXX XX XX. Исправьте его в карточке ученика.`
          : `Не указан номер ${RELATION_WORD[relation]}. Добавьте его в карточке ученика и сохраните.`,
      )
    }

    const parents = await this.parentsOf(student)
    const account = this.pickAccount(parents, student.id, relation, phone)
    if (account && !account.isActive) {
      throw new BadRequestException('Аккаунт этого родителя заблокирован: доступ по SMS не выдаётся')
    }
    const at = new Date().toISOString()
    const base = { relation, phone, at }

    // Провайдера нет — ничего не готовим: ни пароля, ни аккаунта, ни расхода лимита. Нажатие остаётся в журнале.
    if (!this.sms.isConfigured()) {
      await this.journal(student, relation, phone, actor, 'FAILED', 'NOT_CONFIGURED')
      return this.failure(base, 'NOT_CONFIGURED')
    }

    // Лимиты держатся атомарно: из пачки одновременных нажатий на один номер проходит одно.
    const row = await this.reserve(student, relation, phone, actor)

    // Всё, что может подвести, готовим ДО отправки: после SMS остаётся одна короткая запись в базу.
    const password = readablePassword(8)
    const hash = await bcrypt.hash(password, 10)
    const text = parentAccessSms({
      phone,
      password,
      // Один номер у родителей нескольких детей — имя ребёнка помогает отличить пароли.
      childName: (await this.phoneHasOtherChildren(phone, student)) ? student.firstName : undefined,
    })

    const delivery = await this.sms.sendOne(phone, text)
    if (!delivery.sent) {
      await this.finish(row.id, 'FAILED', delivery.reason)
      return this.failure(base, delivery.reason)
    }

    try {
      const saved = await this.savePassword(student, relation, phone, account, hash, actor)
      await this.finish(row.id, 'SENT', null, saved.id)
      return { sent: true, ...base, created: saved.created }
    } catch (e) {
      // SMS уже у родителя, а пароль не сохранился: честно говорим об этом, не молчим.
      this.logger.error(`Доступ родителю: SMS ушло, но пароль не сохранён (${e instanceof Error ? e.name : 'ошибка'})`)
      await this.finish(row.id, 'SENT', 'SAVE_FAILED').catch(() => undefined)
      return this.failure(base, 'SAVE_FAILED')
    }
  }

  // ───────────────────────────── внутреннее ─────────────────────────────

  private failure(base: { relation: ParentRelation; phone: string; at: string }, reason: ParentSmsFailReason): ParentAccessResult {
    return { sent: false, ...base, reason, message: FAIL_MESSAGES[reason] }
  }

  private rawPhone(s: StudentRow, relation: ParentRelation): string | null {
    return (relation === 'MOTHER' ? s.motherPhone : s.fatherPhone) ?? null
  }

  /** Ученик своей школы и своего класса (учитель — только своих классов): иначе 403. */
  private async loadStudent(actor: AuthUser, studentId: string): Promise<StudentRow> {
    const s = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        status: true,
        groupId: true,
        kindergartenId: true,
        motherName: true,
        motherPhone: true,
        fatherName: true,
        fatherPhone: true,
      },
    })
    if (!s) throw new NotFoundException('Ученик не найден')
    await this.classAccess.assertStaffAccess(actor, { id: s.groupId, kindergartenId: s.kindergartenId })
    return s
  }

  /** Родительские аккаунты этого ребёнка в его школе. */
  private parentsOf(student: StudentRow): Promise<ParentRow[]> {
    return this.prisma.user.findMany({
      where: { role: 'PARENT', childId: student.id, kindergartenId: student.kindergartenId },
      select: { id: true, email: true, phone: true, isActive: true, lastLoginAt: true },
    })
  }

  /**
   * Чей это аккаунт: сначала с тем же номером (в том числе заведённый письмом-приглашением), потом тот, что эта кнопка
   * создавала для мамы/папы раньше (номер в карточке мог смениться). Не нашли — будет создан новый.
   */
  private pickAccount(parents: ParentRow[], studentId: string, relation: ParentRelation, phone: string): ParentRow | undefined {
    return (
      parents.find((p) => normalizeTjPhone(p.phone) === phone) ??
      parents.find((p) => p.email === parentSmsEmail(studentId, relation))
    )
  }

  /** У этого номера в этой школе есть родительские аккаунты других детей. */
  private async phoneHasOtherChildren(phone: string, student: StudentRow): Promise<boolean> {
    const n = await this.prisma.user.count({
      where: {
        role: 'PARENT',
        kindergartenId: student.kindergartenId,
        childId: { not: student.id },
        phone,
      },
    })
    return n > 0
  }

  /**
   * Пауза и суточный лимит на номер. Запись «занимается» под замком на номере: параллельные нажатия встают в
   * очередь и видят друг друга, поэтому лимит не обойти пачкой запросов.
   */
  private async reserve(student: StudentRow, relation: ParentRelation, phone: string, actor: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${`parent-sms:${phone}`}))) AS l`
      const wait = await this.waitFor(tx, phone)
      if (wait.daily) {
        throw tooMany(
          'SMS_DAILY_LIMIT',
          `На этот номер уже отправлено ${SMS_DAILY_LIMIT} SMS за сутки. Попробуйте позже.`,
          wait.retryAfter,
        )
      }
      if (wait.retryAfter > 0) {
        throw tooMany('SMS_TOO_SOON', `SMS на этот номер уже отправлялось. Подождите ${wait.retryAfter} сек.`, wait.retryAfter)
      }
      return tx.parentSmsAccess.create({
        data: {
          studentId: student.id,
          kindergartenId: student.kindergartenId,
          relation,
          phone,
          actorId: actor.sub,
          status: 'PENDING',
        },
        select: { id: true },
      })
    })
  }

  /**
   * Сколько ждать до следующего SMS на номер. Считаются отправленные и ещё идущие (PENDING); не ушедшие
   * ничего не стоят, поэтому повтор после сбоя разрешён сразу.
   */
  private async waitFor(
    db: Pick<PrismaService, 'parentSmsAccess'>,
    phone: string,
  ): Promise<{ retryAfter: number; daily: boolean }> {
    const now = Date.now()
    const recent = await db.parentSmsAccess.findMany({
      where: { phone, status: { in: ['PENDING', 'SENT'] }, createdAt: { gt: new Date(now - DAY_MS) } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })
    if (recent.length >= SMS_DAILY_LIMIT) {
      const frees = recent[SMS_DAILY_LIMIT - 1].createdAt.getTime() + DAY_MS
      return { retryAfter: Math.max(1, Math.ceil((frees - now) / 1000)), daily: true }
    }
    if (recent.length > 0) {
      const frees = recent[0].createdAt.getTime() + SMS_COOLDOWN_SECONDS * 1000
      if (frees > now) return { retryAfter: Math.ceil((frees - now) / 1000), daily: false }
    }
    return { retryAfter: 0, daily: false }
  }

  /** Нажатие, которое не дошло до отправки (SMS не подключены): пишем в журнал, лимит не тратим. */
  private async journal(
    student: StudentRow,
    relation: ParentRelation,
    phone: string,
    actor: AuthUser,
    status: ParentSmsStatus,
    failReason: ParentSmsFailReason,
  ) {
    await this.prisma.parentSmsAccess.create({
      data: {
        studentId: student.id,
        kindergartenId: student.kindergartenId,
        relation,
        phone,
        actorId: actor.sub,
        status,
        failReason,
      },
    })
  }

  private async finish(id: string, status: ParentSmsStatus, failReason: ParentSmsFailReason | string | null, parentUserId?: string) {
    await this.prisma.parentSmsAccess.update({
      where: { id },
      data: { status, failReason, ...(parentUserId ? { parentUserId } : {}) },
    })
  }

  /**
   * SMS ушло — теперь меняем пароль: создаём аккаунт или обновляем найденный, включаем обязательную смену пароля
   * при первом входе и закрываем старые сессии (прежний пароль больше не работает нигде).
   */
  private async savePassword(
    student: StudentRow,
    relation: ParentRelation,
    phone: string,
    account: ParentRow | undefined,
    passwordHash: string,
    actor: AuthUser,
  ): Promise<{ id: string; created: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      let id: string
      let created = false
      if (account) {
        await tx.user.update({
          where: { id: account.id },
          data: { passwordHash, mustChangePassword: true, phone },
        })
        id = account.id
      } else {
        const name = (relation === 'MOTHER' ? student.motherName : student.fatherName)?.trim()
        const made = await tx.user.create({
          data: {
            email: parentSmsEmail(student.id, relation),
            passwordHash,
            fullName: name || `${RELATION_TITLE[relation]} ${student.lastName} ${student.firstName}`.trim(),
            phone,
            role: 'PARENT',
            kindergartenId: student.kindergartenId,
            childId: student.id,
            isActive: true,
            mustChangePassword: true,
          },
          select: { id: true },
        })
        id = made.id
        created = true
      }
      await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } })
      // Журнал: кто, когда, кому. Пароля и текста SMS здесь нет.
      await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: 'PASSWORD_CHANGE',
          entity: 'ParentAccess',
          entityId: id,
          diff: { via: 'SMS', studentId: student.id, relation, phone: maskPhone(phone), created },
        },
      })
      return { id, created }
    })
  }
}
