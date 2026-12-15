import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common'
import type { ParentRelation, ParentSmsStatus, Prisma } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { randomBytes } from 'node:crypto'

import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import type { AuthUser } from '../../common/types/jwt-payload'
import { readablePassword } from '../../common/random-password'
import { maskPhone, normalizeTjPhone } from '../../common/phone'
import { ClassAccessService } from '../class-access/class-access.service'
import { SmsService } from '../push/sms.service'
import { parentAccessSms, parentChildAddedSms } from './parent-sms.text'

/** Не чаще раза в минуту на номер. */
export const SMS_COOLDOWN_SECONDS = 60
/** Не больше 5 SMS в сутки на номер. */
export const SMS_DAILY_LIMIT = 5
const DAY_MS = 24 * 60 * 60 * 1000

/** Почему доступ не выдан. Экран переводит коды на язык интерфейса; `message` — запасной русский текст. */
export type ParentSmsFailReason = 'NOT_CONFIGURED' | 'REJECTED' | 'NETWORK' | 'SAVE_FAILED' | 'LINK_FAILED'

export const FAIL_MESSAGES: Record<ParentSmsFailReason, string> = {
  NOT_CONFIGURED: 'SMS пока не подключены. Пароль родителя не менялся.',
  REJECTED: 'SMS-оператор не принял сообщение (проверьте номер). Пароль родителя не менялся.',
  NETWORK: 'Не удалось связаться с SMS-оператором. Пароль родителя не менялся — попробуйте позже.',
  SAVE_FAILED:
    'SMS ушло, но пароль не удалось сохранить, поэтому он не заработает. Нажмите кнопку ещё раз — придёт новый пароль.',
  LINK_FAILED: 'SMS ушло, но ребёнка не удалось добавить к аккаунту родителя. Нажмите кнопку ещё раз.',
}

/**
 * Чем закончилось нажатие:
 *  CREATED            — аккаунта на номер не было: создан, пароль ушёл по SMS;
 *  LINKED             — аккаунт на номер уже был: ребёнок добавлен к нему, пароль НЕ менялся, SMS без пароля;
 *  PASSWORD_RESET     — «Выдать новый пароль»: прежний пароль закрыт, новый ушёл по SMS;
 *  ALREADY_HAS_ACCESS — ребёнок уже на этом аккаунте: ничего не отправлялось и не менялось.
 */
export type ParentAccessOutcome = 'CREATED' | 'LINKED' | 'PASSWORD_RESET' | 'ALREADY_HAS_ACCESS'

/** Аккаунт родителя в человеческом виде. Пароля здесь нет и не бывает. */
export interface ParentAccountView {
  /** Логин аккаунта: +992…. Может отличаться от номера в карточке, если номер в карточке потом меняли. */
  phone: string | null
  /** Дети аккаунта, которых сотрудник вправе видеть (учитель — только своих классов): «Фамилия Имя». */
  children: string[]
  /** Сколько детей аккаунта сотрудник не видит (чужие классы). */
  hiddenChildren: number
}

/** Ответ на нажатие. Пароля здесь нет и не бывает: его знает только получатель SMS. */
export interface ParentAccessResult {
  sent: boolean
  outcome?: ParentAccessOutcome
  relation: ParentRelation
  /** Номер из карточки, на который ушло (или не ушло) SMS: «+992XXXXXXXXX». */
  phone: string
  at: string
  /** Аккаунт, к которому относится результат (после нажатия: с учётом добавленного ребёнка). */
  account?: ParentAccountView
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
  /** В этой школе уже есть родительский аккаунт на этот номер. */
  hasAccount: boolean
  /** Этот ребёнок уже на этом аккаунте: «Дать доступ» не нужен, нужен только «Выдать новый пароль». */
  linked: boolean
  /** Аккаунт номера и его дети; null — аккаунта ещё нет. */
  account: ParentAccountView | null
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

const ACCOUNT_SELECT = {
  id: true,
  email: true,
  phone: true,
  isActive: true,
  lastLoginAt: true,
  childId: true,
  createdAt: true,
  extraKids: { select: { id: true } },
} satisfies Prisma.UserSelect

interface AccountRow {
  id: string
  email: string
  phone: string | null
  isActive: boolean
  lastLoginAt: Date | null
  /** Основной ребёнок аккаунта. */
  childId: string | null
  createdAt: Date
  /** Остальные дети аккаунта. */
  extraKids: { id: string }[]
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

/** Ребёнок уже на этом аккаунте: основной (childId) или дополнительный (extraKids). */
function isLinked(account: AccountRow, studentId: string): boolean {
  return account.childId === studentId || account.extraKids.some((k) => k.id === studentId)
}

/**
 * Из нескольких аккаунтов одного номера выбираем одного, всегда одного и того же: сначала тот, где ребёнок уже есть
 * (так не обходим блокировку и не плодим связи), потом действующий, потом самый старый, потом по id.
 */
function rank(rows: AccountRow[], studentId: string): AccountRow[] {
  return [...rows].sort(
    (a, b) =>
      Number(isLinked(b, studentId)) - Number(isLinked(a, studentId)) ||
      Number(b.isActive) - Number(a.isActive) ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  )
}

/**
 * Доступ родителю по SMS.
 *
 * Директор, админ или учитель класса нажимает «Дать доступ» рядом с номером мамы или папы. Система сама создаёт
 * пароль и отправляет на номер из карточки SMS с логином (номер телефона) и паролем. Никто из персонала пароля
 * не видит и не вводит: в ответе API его нет, в базе только хеш, в журнале только факт нажатия.
 *
 * Один номер телефона — один аккаунт родителя в школе, и в нём все дети этого номера (первый — User.childId,
 * остальные — User.extraKids). Что делает «Дать доступ»:
 *  - аккаунта на номер нет → создаёт его, пароль уходит по SMS;
 *  - аккаунт есть, а этого ребёнка в нём нет → добавляет ребёнка к аккаунту. Пароль и открытые сессии не
 *    трогаются, родителю уходит SMS без пароля («ребёнок добавлен»);
 *  - ребёнок уже в аккаунте → ничего не делает и честно говорит об этом. Пароль меняет только отдельная кнопка
 *    «Выдать новый пароль» (newPassword): прежний пароль закрывается, сессии закрываются, новый уходит по SMS.
 * Аккаунты других школ с тем же номером не затрагиваются никогда: номер между школами не уникален.
 *
 * Порядок строго такой: проверки → SMS → запись в базу. Не ушло SMS (провайдер не подключён, отказ, нет связи) —
 * ничего не меняется, человек видит причину.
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
      const account = phone ? await this.findAccount(student, relation, phone) : undefined
      const lastRow = log.find((r) => r.relation === relation)
      const wait = phone ? await this.waitFor(this.prisma, phone) : { retryAfter: 0, daily: false }
      items.push({
        relation,
        name: (relation === 'MOTHER' ? student.motherName : student.fatherName)?.trim() || null,
        phone,
        rawPhone: !phone && rawPhone && hasDigits(rawPhone) ? rawPhone.trim() : null,
        hasAccount: !!account,
        linked: !!account && isLinked(account, student.id),
        account: account ? await this.view(actor, student, account) : null,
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

  // ───────────────────────────── «Дать доступ» ─────────────────────────────

  async give(actor: AuthUser, studentId: string, relation: ParentRelation): Promise<ParentAccessResult> {
    const { student, phone, account, base } = await this.prepare(actor, studentId, relation)

    // Ребёнок уже на аккаунте: ничего не отправляем и не меняем. Новый пароль — только отдельной кнопкой.
    if (account && isLinked(account, student.id)) {
      return { sent: false, outcome: 'ALREADY_HAS_ACCESS', ...base, account: await this.view(actor, student, account) }
    }

    // Провайдера нет — ничего не готовим: ни пароля, ни аккаунта, ни расхода лимита. Нажатие остаётся в журнале.
    if (!this.sms.isConfigured()) {
      await this.journal(student, relation, phone, actor, 'FAILED', 'NOT_CONFIGURED')
      return this.failure(base, 'NOT_CONFIGURED')
    }

    // Лимиты держатся атомарно: из пачки одновременных нажатий на один номер проходит одно.
    const row = await this.reserve(student, relation, phone, actor)
    return account
      ? this.addChild(actor, student, relation, phone, account, row.id, base)
      : this.createAccount(actor, student, relation, phone, row.id, base)
  }

  /** Аккаунт номера уже есть, ребёнка в нём нет: добавляем, пароль и сессии не трогаем. */
  private async addChild(
    actor: AuthUser,
    student: StudentRow,
    relation: ParentRelation,
    phone: string,
    account: AccountRow,
    rowId: string,
    base: { relation: ParentRelation; phone: string; at: string },
  ): Promise<ParentAccessResult> {
    // Сначала SMS: не ушло — ребёнок к аккаунту не добавляется.
    const delivery = await this.sms.sendOne(phone, parentChildAddedSms({ phone, childName: student.firstName }))
    if (!delivery.sent) {
      await this.finish(rowId, 'FAILED', delivery.reason)
      return this.failure(base, delivery.reason)
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        // Основного ребёнка у аккаунта нет — этот становится основным, иначе дополнительным.
        await tx.user.update({
          where: { id: account.id },
          data: account.childId ? { extraKids: { connect: { id: student.id } } } : { childId: student.id },
        })
        // Журнал: кто, когда, кому. Пароль здесь не участвует.
        await tx.auditLog.create({
          data: {
            actorId: actor.sub,
            action: 'UPDATE',
            entity: 'ParentAccess',
            entityId: account.id,
            diff: { via: 'SMS', outcome: 'LINKED', studentId: student.id, relation, phone: maskPhone(phone) },
          },
        })
      })
      await this.finish(rowId, 'SENT', null, account.id)
      return { sent: true, outcome: 'LINKED', ...base, account: await this.viewById(actor, student, account.id) }
    } catch (e) {
      // SMS «ребёнок добавлен» уже у родителя, а связь не записалась: честно говорим об этом, не молчим.
      this.logger.error(`Доступ родителю: SMS ушло, но ребёнок не добавлен (${e instanceof Error ? e.name : 'ошибка'})`)
      await this.finish(rowId, 'SENT', 'LINK_FAILED').catch(() => undefined)
      return this.failure(base, 'LINK_FAILED')
    }
  }

  /** Аккаунта на номер нет: создаём, пароль придумывает система и отправляет только на номер. */
  private async createAccount(
    actor: AuthUser,
    student: StudentRow,
    relation: ParentRelation,
    phone: string,
    rowId: string,
    base: { relation: ParentRelation; phone: string; at: string },
  ): Promise<ParentAccessResult> {
    // Всё, что может подвести, готовим ДО отправки: после SMS остаётся одна короткая запись в базу.
    const password = readablePassword(8)
    const hash = await bcrypt.hash(password, 10)
    const email = await this.freeEmail(student.id, relation)

    const delivery = await this.sms.sendOne(phone, parentAccessSms({ phone, password }))
    if (!delivery.sent) {
      await this.finish(rowId, 'FAILED', delivery.reason)
      return this.failure(base, delivery.reason)
    }

    try {
      const saved = await this.prisma.$transaction(async (tx) => {
        const name = (relation === 'MOTHER' ? student.motherName : student.fatherName)?.trim()
        const made = await tx.user.create({
          data: {
            email,
            passwordHash: hash,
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
        await tx.auditLog.create({
          data: {
            actorId: actor.sub,
            action: 'PASSWORD_CHANGE',
            entity: 'ParentAccess',
            entityId: made.id,
            diff: { via: 'SMS', outcome: 'CREATED', studentId: student.id, relation, phone: maskPhone(phone) },
          },
        })
        return made
      })
      await this.finish(rowId, 'SENT', null, saved.id)
      return { sent: true, outcome: 'CREATED', ...base, account: await this.viewById(actor, student, saved.id) }
    } catch (e) {
      // SMS уже у родителя, а пароль не сохранился: честно говорим об этом, не молчим.
      this.logger.error(`Доступ родителю: SMS ушло, но пароль не сохранён (${e instanceof Error ? e.name : 'ошибка'})`)
      await this.finish(rowId, 'SENT', 'SAVE_FAILED').catch(() => undefined)
      return this.failure(base, 'SAVE_FAILED')
    }
  }

  // ───────────────────────────── «Выдать новый пароль» ─────────────────────────────

  /**
   * Родитель забыл пароль. Только для ребёнка, который уже на аккаунте: прежний пароль закрывается, открытые сессии
   * закрываются, новый уходит по SMS. Если номер в карточке поправили (SMS ушло не туда), аккаунт переезжает на
   * номер из карточки — тогда прежний номер доступ теряет.
   */
  async newPassword(actor: AuthUser, studentId: string, relation: ParentRelation): Promise<ParentAccessResult> {
    const { student, phone, account, base } = await this.prepare(actor, studentId, relation)
    if (!account) {
      throw new ConflictException('Аккаунта с этим номером ещё нет. Нажмите «Дать доступ».')
    }
    if (!isLinked(account, student.id)) {
      throw new ConflictException('Этот ребёнок ещё не добавлен к аккаунту родителя. Нажмите «Дать доступ».')
    }

    if (!this.sms.isConfigured()) {
      await this.journal(student, relation, phone, actor, 'FAILED', 'NOT_CONFIGURED')
      return this.failure(base, 'NOT_CONFIGURED')
    }
    const row = await this.reserve(student, relation, phone, actor)

    const password = readablePassword(8)
    const hash = await bcrypt.hash(password, 10)
    const delivery = await this.sms.sendOne(phone, parentAccessSms({ phone, password }))
    if (!delivery.sent) {
      await this.finish(row.id, 'FAILED', delivery.reason)
      return this.failure(base, delivery.reason)
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: account.id },
          data: { passwordHash: hash, mustChangePassword: true, phone },
        })
        // Прежний пароль больше не работает нигде: закрываем все открытые сессии.
        await tx.refreshToken.updateMany({ where: { userId: account.id, revokedAt: null }, data: { revokedAt: new Date() } })
        await tx.auditLog.create({
          data: {
            actorId: actor.sub,
            action: 'PASSWORD_CHANGE',
            entity: 'ParentAccess',
            entityId: account.id,
            diff: { via: 'SMS', outcome: 'PASSWORD_RESET', studentId: student.id, relation, phone: maskPhone(phone) },
          },
        })
      })
      await this.finish(row.id, 'SENT', null, account.id)
      return { sent: true, outcome: 'PASSWORD_RESET', ...base, account: await this.viewById(actor, student, account.id) }
    } catch (e) {
      this.logger.error(`Новый пароль родителю: SMS ушло, но пароль не сохранён (${e instanceof Error ? e.name : 'ошибка'})`)
      await this.finish(row.id, 'SENT', 'SAVE_FAILED').catch(() => undefined)
      return this.failure(base, 'SAVE_FAILED')
    }
  }

  // ───────────────────────────── внутреннее ─────────────────────────────

  /** Общие проверки обеих кнопок: ученик и права, номер из карточки, аккаунт номера в этой школе. */
  private async prepare(actor: AuthUser, studentId: string, relation: ParentRelation) {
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
    const account = await this.findAccount(student, relation, phone)
    if (account && !account.isActive) {
      throw new BadRequestException('Аккаунт этого родителя заблокирован: доступ по SMS не выдаётся')
    }
    return { student, phone, account, base: { relation, phone, at: new Date().toISOString() } }
  }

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

  /**
   * Чей это аккаунт: родительский аккаунт ЭТОЙ школы с тем же номером (в любом написании — «+992 92 123 45 67»,
   * «921234567» — в том числе заведённый письмом-приглашением). Если таких несколько — выбираем одного и того же всегда
   * (см. rank), третий не создаётся. Другие школы не смотрим: номер между школами не уникален.
   *
   * Номер в карточке мог смениться уже после выдачи доступа (первое SMS ушло не туда). Тогда берём аккаунт, который
   * эта кнопка завела для этого ребёнка, если в нём больше никого нет: он переедет на новый номер.
   */
  private async findAccount(student: StudentRow, relation: ParentRelation, phone: string): Promise<AccountRow | undefined> {
    const own = parentSmsEmail(student.id, relation)
    // Номера сравниваем после приведения к одному виду, а не по написанию: сначала лёгкий список (id и номер) всех
    // родителей школы, потом полные строки только тех, кто нужен.
    const withPhone = await this.prisma.user.findMany({
      where: { role: 'PARENT', kindergartenId: student.kindergartenId, phone: { not: null } },
      select: { id: true, phone: true },
    })
    const sameNumber = withPhone.filter((r) => normalizeTjPhone(r.phone) === phone).map((r) => r.id)
    const rows: AccountRow[] = await this.prisma.user.findMany({
      where: {
        role: 'PARENT',
        kindergartenId: student.kindergartenId,
        OR: [
          { id: { in: sameNumber } },
          // уже привязан к этому ребёнку (в том числе с другим номером)
          { childId: student.id },
          { extraKids: { some: { id: student.id } } },
          { email: own },
        ],
      },
      select: ACCOUNT_SELECT,
    })
    const same = rows.filter((r) => normalizeTjPhone(r.phone) === phone)
    if (same.length > 0) return rank(same, student.id)[0]
    return rows.find((r) => r.email === own && r.childId === student.id && r.extraKids.length === 0)
  }

  /**
   * Служебный адрес нового аккаунта. Обычный занят, если этой кнопкой для ребёнка уже заводили аккаунт, а потом
   * номер в карточке сменили и по нему аккаунта нет: берём другой, чтобы запись не упала уже после отправки SMS.
   */
  private async freeEmail(studentId: string, relation: ParentRelation): Promise<string> {
    const usual = parentSmsEmail(studentId, relation)
    const taken = await this.prisma.user.findUnique({ where: { email: usual }, select: { id: true } })
    return taken ? usual.replace('@', `-${randomBytes(3).toString('hex')}@`) : usual
  }

  /** Аккаунт и его дети. Учитель видит имена только детей своих классов, остальных — числом. */
  private async view(actor: AuthUser, student: StudentRow, account: AccountRow): Promise<ParentAccountView> {
    const ids = [account.childId, ...account.extraKids.map((k) => k.id)].filter((x): x is string => !!x)
    const kids = await this.prisma.student.findMany({
      where: { id: { in: ids }, kindergartenId: student.kindergartenId },
      select: { id: true, firstName: true, lastName: true, groupId: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    })
    const mine = this.classAccess.isAdmin(actor) ? null : new Set(await this.classAccess.teacherGroupIds(actor))
    const shown = mine ? kids.filter((k) => mine.has(k.groupId)) : kids
    return {
      phone: normalizeTjPhone(account.phone),
      children: shown.map((k) => `${k.firstName} ${k.lastName}`.trim()),
      hiddenChildren: kids.length - shown.length,
    }
  }

  private async viewById(actor: AuthUser, student: StudentRow, accountId: string): Promise<ParentAccountView | undefined> {
    const fresh = await this.prisma.user.findUnique({ where: { id: accountId }, select: ACCOUNT_SELECT })
    return fresh ? this.view(actor, student, fresh) : undefined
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
}
