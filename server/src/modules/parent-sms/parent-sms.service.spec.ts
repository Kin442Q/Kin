import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common'
import bcrypt from 'bcryptjs'

import { ParentSmsService, SMS_DAILY_LIMIT, parentSmsEmail } from './parent-sms.service'
import { SMS_MAX_PARTS, smsParts } from './parent-sms.text'
import { ClassAccessService } from '../class-access/class-access.service'
import type { AuthUser } from '../../common/types/jwt-payload'
import type { SmsDelivery } from '../push/sms-provider'

// Пароль хешируется по-настоящему (bcrypt, цена 10), а тесты по 5–6 нажатий подряд: на загруженной машине 5 секунд по умолчанию мало.
jest.setTimeout(30000)

/**
 * Состояние в памяти вместо Postgres: нужны сами правила (права, лимиты, порядок «SMS → запись», один аккаунт на номер).
 * Транзакции идут по очереди: так замок на номере (pg_advisory_xact_lock) ведёт себя в настоящей базе.
 * Настоящая база проверяется отдельным живым прогоном.
 */
interface UserRow {
  id: string
  email: string
  passwordHash: string
  fullName: string
  role: string
  phone: string | null
  kindergartenId: string | null
  groupId: string | null
  /** Основной ребёнок. */
  childId: string | null
  /** Остальные дети (User.extraKids). */
  extraKidIds?: string[]
  isActive: boolean
  lastLoginAt: Date | null
  mustChangePassword: boolean
  createdAt?: Date
  teachingGroups: { id: string }[]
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
interface LogRow {
  id: string
  studentId: string
  kindergartenId: string | null
  relation: string
  phone: string
  parentUserId: string | null
  actorId: string | null
  status: string
  failReason: string | null
  createdAt: Date
}

class FakeDb {
  users: UserRow[] = []
  students: StudentRow[] = []
  smsLog: LogRow[] = []
  refresh: { userId: string; revokedAt: Date | null }[] = []
  audit: Array<Record<string, any>> = []
  failUserWrites = false
  private tail: Promise<unknown> = Promise.resolve()
  private seq = 0

  private match(u: UserRow, where: Record<string, any>): boolean {
    return Object.entries(where).every(([k, v]) => {
      if (k === 'OR') return (v as Record<string, any>[]).some((w) => this.match(u, w))
      if (k === 'extraKids') return (u.extraKidIds ?? []).includes(v.some.id)
      const cur = (u as any)[k] ?? null
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('in' in v) return (v.in as unknown[]).includes(cur)
        if ('not' in v) return cur !== v.not
        throw new Error(`fake-db: неподдерживаемое условие для «${k}»`)
      }
      return cur === (v ?? null)
    })
  }
  /** Строка так, как её отдаёт Prisma с select: дети списком, дата создания всегда есть. */
  private row(u: UserRow) {
    return { ...u, createdAt: u.createdAt ?? new Date(0), extraKids: (u.extraKidIds ?? []).map((id) => ({ id })) }
  }

  student = {
    findUnique: async ({ where }: any) => this.students.find((s) => s.id === where.id) ?? null,
    findMany: async ({ where }: any) =>
      this.students
        .filter(
          (s) =>
            (where.id?.in ? where.id.in.includes(s.id) : true) &&
            (where.kindergartenId === undefined || s.kindergartenId === where.kindergartenId),
        )
        .sort((a, b) => a.firstName.localeCompare(b.firstName) || a.lastName.localeCompare(b.lastName)),
  }
  user = {
    findUnique: async ({ where }: any) => {
      const u = this.users.find((x) => (where.id ? x.id === where.id : x.email === where.email))
      return u ? this.row(u) : null
    },
    findMany: async ({ where }: any) => this.users.filter((u) => this.match(u, where)).map((u) => this.row(u)),
    update: async ({ where, data }: any) => {
      if (this.failUserWrites) throw new Error('db down')
      const u = this.users.find((x) => x.id === where.id)!
      const { extraKids, ...rest } = data
      Object.assign(u, rest)
      if (extraKids?.connect) u.extraKidIds = [...(u.extraKidIds ?? []), extraKids.connect.id]
      return u
    },
    create: async ({ data }: any) => {
      if (this.failUserWrites) throw new Error('db down')
      if (this.users.some((u) => u.email === data.email)) throw new Error('Unique constraint failed on email')
      const u: UserRow = {
        id: `u${++this.seq}`,
        lastLoginAt: null,
        groupId: null,
        teachingGroups: [],
        mustChangePassword: false,
        extraKidIds: [],
        createdAt: new Date(),
        ...data,
      }
      this.users.push(u)
      return u
    },
  }
  parentSmsAccess = {
    findMany: async ({ where, orderBy, take }: any) => {
      let rows = this.smsLog.filter((r) => {
        if (where.phone && r.phone !== where.phone) return false
        if (where.studentId && r.studentId !== where.studentId) return false
        if (where.status?.in && !where.status.in.includes(r.status)) return false
        if (where.status?.not && r.status === where.status.not) return false
        if (where.createdAt?.gt && !(r.createdAt > where.createdAt.gt)) return false
        return true
      })
      if (orderBy?.createdAt === 'desc') rows = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      if (take) rows = rows.slice(0, take)
      return rows.map((r) => ({ ...r, actor: this.users.find((u) => u.id === r.actorId) ?? null }))
    },
    create: async ({ data }: any) => {
      const row: LogRow = { id: `l${++this.seq}`, parentUserId: null, failReason: null, createdAt: new Date(), ...data }
      this.smsLog.push(row)
      return row
    },
    update: async ({ where, data }: any) => {
      const row = this.smsLog.find((r) => r.id === where.id)!
      Object.assign(row, data)
      return row
    },
  }
  refreshToken = {
    updateMany: async ({ where, data }: any) => {
      for (const t of this.refresh) if (t.userId === where.userId && t.revokedAt === null) t.revokedAt = data.revokedAt
      return { count: 0 }
    },
  }
  auditLog = {
    create: async ({ data }: any) => {
      this.audit.push(data)
      return data
    },
  }
  $queryRaw = async () => []
  $transaction = async (fn: (tx: this) => Promise<unknown>) => {
    const run = this.tail.then(() => fn(this))
    this.tail = run.catch(() => undefined)
    return run
  }
}

/** Поддельный отправитель SMS: запоминает всё, что «отправил». Пароль из текста достаёт только тест. */
class FakeSms {
  configured = true
  outbox: { to: string; text: string }[] = []
  next: SmsDelivery = { sent: true }
  isConfigured() {
    return this.configured
  }
  async sendOne(to: string, text: string): Promise<SmsDelivery> {
    if (!this.configured) return { sent: false, reason: 'NOT_CONFIGURED' }
    if (!this.next.sent) return this.next
    this.outbox.push({ to, text })
    return { sent: true }
  }
  lastText(): string {
    return this.outbox[this.outbox.length - 1].text
  }
  /** Пароль последнего отправленного SMS. */
  /** Пароль из SMS с номером i (по порядку отправки). */
  passwordOf(i: number): string {
    const m = /пароль: (\S+?)\. /.exec(this.outbox[i].text)
    if (!m) throw new Error('В SMS нет пароля: ' + this.outbox[i].text)
    return m[1]
  }

  lastPassword(): string {
    const m = /пароль: (\S+?)\. /.exec(this.lastText())
    if (!m) throw new Error('в SMS нет пароля')
    return m[1]
  }
}

const SCHOOL = 'school-1'

const admin: AuthUser = { sub: 'admin1', email: 'a@x.tj', role: 'ADMIN', kindergartenId: SCHOOL }
const teacher: AuthUser = { sub: 't1', email: 't@x.tj', role: 'TEACHER', kindergartenId: SCHOOL, groupId: 'class-5a' }

const userBase = {
  passwordHash: 'x', phone: null, kindergartenId: SCHOOL, groupId: null, childId: null,
  isActive: true, lastLoginAt: null, mustChangePassword: false, teachingGroups: [],
}

function setup() {
  const db = new FakeDb()
  const sms = new FakeSms()
  db.users.push(
    { ...userBase, id: 'admin1', email: 'a@x.tj', fullName: 'Директор Иванов', role: 'ADMIN' },
    { ...userBase, id: 't1', email: 't@x.tj', fullName: 'Учитель Петрова', role: 'TEACHER', groupId: 'class-5a' },
  )
  db.students.push({
    id: 'stu1', firstName: 'Али', lastName: 'Рахимов', status: 'ACTIVE', groupId: 'class-5a', kindergartenId: SCHOOL,
    motherName: 'Дилафруз', motherPhone: '+992 92 123 45 67', fatherName: 'Рустам', fatherPhone: '+992 93 765 43 21',
  })
  const classAccess = new ClassAccessService(db as any)
  const service = new ParentSmsService(db as any, sms as any, classAccess)
  /** «Прошла минута»: старые нажатия больше не держат паузу. */
  const age = (ms: number) => db.smsLog.forEach((r) => (r.createdAt = new Date(r.createdAt.getTime() - ms)))
  /** Ещё дети с теми же родителями (у них те же номера мамы и папы). */
  const addSiblings = () => {
    db.students.push(
      { ...db.students[0], id: 'stu2', firstName: 'Зарина', lastName: 'Рахимова', groupId: 'class-5a' },
      { ...db.students[0], id: 'stu3', firstName: 'Мария', lastName: 'Рахимова', groupId: 'class-7b' },
    )
  }
  return { db, sms, service, age, addSiblings }
}

/** Родительские аккаунты, на которых есть этот ребёнок (основной или дополнительный). */
const accountsOf = (db: FakeDb, childId = 'stu1') =>
  db.users.filter((u) => u.role === 'PARENT' && (u.childId === childId || (u.extraKidIds ?? []).includes(childId)))
const parents = (db: FakeDb) => db.users.filter((u) => u.role === 'PARENT')

describe('ParentSmsService.give — аккаунта на номер ещё нет', () => {
  it('создаёт аккаунт родителя, шлёт SMS с логином и паролем, пароль хранится только хешем и нигде не возвращается', async () => {
    const { db, sms, service } = setup()
    const res = await service.give(admin, 'stu1', 'MOTHER')

    expect(res).toMatchObject({
      sent: true, outcome: 'CREATED', relation: 'MOTHER', phone: '+992921234567',
      account: { phone: '+992921234567', children: ['Али Рахимов'], hiddenChildren: 0 },
    })
    expect(sms.outbox).toHaveLength(1)
    expect(sms.outbox[0].to).toBe('+992921234567')
    const text = sms.outbox[0].text
    expect(text).toContain('Логин: +992921234567')
    expect(smsParts(text)).toBeLessThanOrEqual(SMS_MAX_PARTS)

    const password = sms.lastPassword()
    expect(password).toMatch(/^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/) // 8 знаков без 0/o, 1/l/i

    const [parent] = accountsOf(db)
    expect(parent).toMatchObject({
      role: 'PARENT', childId: 'stu1', kindergartenId: SCHOOL, phone: '+992921234567', isActive: true,
      mustChangePassword: true, fullName: 'Дилафруз', email: parentSmsEmail('stu1', 'MOTHER'),
    })
    expect(parent.passwordHash).not.toContain(password)
    expect(await bcrypt.compare(password, parent.passwordHash)).toBe(true)

    // пароль не просачивается ни в ответ, ни в журнал, ни в аудит
    const everything = JSON.stringify([res, db.smsLog, db.audit])
    expect(everything).not.toContain(password)
    expect(db.smsLog[0]).toMatchObject({ status: 'SENT', failReason: null, actorId: 'admin1', parentUserId: parent.id, phone: '+992921234567' })
    expect(db.audit[0]).toMatchObject({ actorId: 'admin1', action: 'PASSWORD_CHANGE', entity: 'ParentAccess', entityId: parent.id })
    expect(db.audit[0].diff).toMatchObject({ outcome: 'CREATED', phone: '+992•••••4567' }) // номер в аудите замаскирован
  })

  it('«папа» — отдельный аккаунт со своим номером', async () => {
    const { db, sms, service } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    sms.outbox.length = 0
    const res = await service.give(admin, 'stu1', 'FATHER')
    expect(res).toMatchObject({ sent: true, outcome: 'CREATED', phone: '+992937654321' })
    expect(accountsOf(db)).toHaveLength(2)
    expect(sms.outbox[0].to).toBe('+992937654321')
  })

  it('аккаунт чужой школы с тем же номером не трогается и не используется: в этой школе создаётся свой', async () => {
    const { db, sms, service } = setup()
    db.users.push({
      ...userBase, id: 'other', email: 'x@other.tj', passwordHash: 'untouched', fullName: 'Другой', role: 'PARENT',
      phone: '+992921234567', kindergartenId: 'school-2', childId: 'stuX',
    })
    const res = await service.give(admin, 'stu1', 'MOTHER')
    expect(res.outcome).toBe('CREATED')
    expect(accountsOf(db)).toHaveLength(1)
    expect(accountsOf(db)[0].id).not.toBe('other')
    const other = db.users.find((u) => u.id === 'other')!
    expect(other).toMatchObject({ passwordHash: 'untouched', childId: 'stuX', mustChangePassword: false })
    expect(other.extraKidIds ?? []).toEqual([])
    expect(res.account!.children).toEqual(['Али Рахимов']) // чужих детей не видно
    expect(sms.outbox).toHaveLength(1)
  })

  it('служебный адрес уже занят (прежний аккаунт этой кнопки переехал на другой номер) — берётся другой, запись не падает после SMS', async () => {
    const { db, sms, service } = setup()
    db.users.push({
      ...userBase, id: 'old', email: parentSmsEmail('stu1', 'MOTHER'), fullName: 'Прежний', role: 'PARENT',
      phone: '+992900000001', childId: 'stu1', extraKidIds: ['stuZ'],
    })
    const res = await service.give(admin, 'stu1', 'MOTHER')
    expect(res).toMatchObject({ sent: true, outcome: 'CREATED' })
    expect(parents(db)).toHaveLength(2)
    expect(sms.outbox).toHaveLength(1)
  })
})

describe('ParentSmsService.give — один номер, несколько детей: ОДИН аккаунт', () => {
  it('три ребёнка на одном номере: один аккаунт, каждому «Дать доступ» шлёт логин и НОВЫЙ пароль, старый перестаёт работать', async () => {
    const { db, sms, service, age, addSiblings } = setup()
    addSiblings()

    const first = await service.give(admin, 'stu1', 'MOTHER')
    expect(first.outcome).toBe('CREATED')
    const [parent] = accountsOf(db)

    // родитель вошёл, сменил пароль на свой, сессия открыта
    parent.passwordHash = await bcrypt.hash('my-own-password', 4)
    parent.mustChangePassword = false
    parent.lastLoginAt = new Date()
    db.refresh.push({ userId: parent.id, revokedAt: null })

    age(61_000)
    const second = await service.give(admin, 'stu2', 'MOTHER')
    expect(db.refresh[0].revokedAt).not.toBeNull() // сессии закрыты
    age(61_000)
    const third = await service.give(admin, 'stu3', 'MOTHER')

    expect(second).toMatchObject({ sent: true, outcome: 'LINKED', phone: '+992921234567' })
    expect(third).toMatchObject({ sent: true, outcome: 'LINKED' })
    expect(third.account).toEqual({
      phone: '+992921234567', children: ['Али Рахимов', 'Зарина Рахимова', 'Мария Рахимова'], hiddenChildren: 0,
    })

    // ровно один родительский аккаунт; первый ребёнок основной, остальные дополнительные
    expect(parents(db)).toHaveLength(1)
    expect(parent.childId).toBe('stu1')
    expect(parent.extraKidIds).toEqual(['stu2', 'stu3'])
    for (const id of ['stu1', 'stu2', 'stu3']) expect(accountsOf(db, id)).toEqual([parent])

    // в каждом SMS — логин и пароль; работает только последний, прежние и пароль родителя — нет
    expect(sms.outbox).toHaveLength(3)
    expect(sms.outbox[0].text).toMatch(/^Мактаби ман\. Логин: \+992921234567, пароль: /)
    for (const [i, name] of [[1, 'Зарина'], [2, 'Мария']] as const) {
      const t = sms.outbox[i].text
      expect(t).toBe(
        `Мактаби ман. Ребёнок ${name} добавлен в ваш аккаунт. Логин: +992921234567, пароль: ${sms.passwordOf(i)}. После входа смените пароль.`,
      )
      expect(smsParts(t)).toBeLessThanOrEqual(SMS_MAX_PARTS)
      expect(sms.outbox[i].to).toBe('+992921234567')
    }
    expect(await bcrypt.compare(sms.passwordOf(2), parent.passwordHash)).toBe(true)
    expect(await bcrypt.compare(sms.passwordOf(1), parent.passwordHash)).toBe(false)
    expect(await bcrypt.compare(sms.passwordOf(0), parent.passwordHash)).toBe(false)
    expect(await bcrypt.compare('my-own-password', parent.passwordHash)).toBe(false)
    expect(parent.mustChangePassword).toBe(true)

    // пароля нет нигде
    for (const i of [0, 1, 2]) {
      expect(JSON.stringify([first, second, third, db.smsLog, db.audit])).not.toContain(sms.passwordOf(i))
    }
    expect(db.audit.map((a) => a.diff.outcome)).toEqual(['CREATED', 'LINKED', 'LINKED'])
    expect(db.audit[1]).toMatchObject({ action: 'PASSWORD_CHANGE', entity: 'ParentAccess', entityId: parent.id })
    expect(db.smsLog.map((r) => [r.status, r.failReason, r.parentUserId])).toEqual([
      ['SENT', null, parent.id], ['SENT', null, parent.id], ['SENT', null, parent.id],
    ])
  })

  it('повторное «Дать доступ» ребёнку, который уже на аккаунте: уходит логин и НОВЫЙ пароль, прежний закрыт, сессии закрыты', async () => {
    const { db, sms, service, age, addSiblings } = setup()
    addSiblings()
    await service.give(admin, 'stu1', 'MOTHER')
    age(61_000)
    await service.give(admin, 'stu2', 'MOTHER')
    const [parent] = accountsOf(db)
    db.refresh.push({ userId: parent.id, revokedAt: null })
    age(61_000)

    const res = await service.give(admin, 'stu1', 'MOTHER')
    expect(res).toMatchObject({ sent: true, outcome: 'PASSWORD_RESET', phone: '+992921234567' })
    expect(res.account).toEqual({ phone: '+992921234567', children: ['Али Рахимов', 'Зарина Рахимова'], hiddenChildren: 0 })
    expect(sms.lastText()).toBe(
      `Мактаби ман. Логин: +992921234567, пароль: ${sms.lastPassword()}. После входа смените пароль.`,
    )
    expect(await bcrypt.compare(sms.lastPassword(), parent.passwordHash)).toBe(true)
    expect(await bcrypt.compare(sms.passwordOf(1), parent.passwordHash)).toBe(false)
    expect(parent.mustChangePassword).toBe(true)
    expect(db.refresh.every((r) => r.revokedAt !== null)).toBe(true)
    expect(sms.outbox).toHaveLength(3)
    expect(parent.extraKidIds).toEqual(['stu2']) // дети не меняются
    expect(parents(db)).toHaveLength(1)
  })

  it('лимит на НОМЕР: следующему ребёнку того же номера сразу после первого — 429, ребёнок не добавляется', async () => {
    const { db, sms, service, addSiblings } = setup()
    addSiblings()
    await service.give(admin, 'stu1', 'MOTHER')
    const err = await service.give(admin, 'stu2', 'MOTHER').catch((e) => e)
    expect(err).toBeInstanceOf(HttpException)
    expect(err.getStatus()).toBe(429)
    expect(err.getResponse()).toMatchObject({ code: 'SMS_TOO_SOON' })
    expect(accountsOf(db)[0].extraKidIds ?? []).toEqual([])
    expect(sms.outbox).toHaveLength(1)
  })

  it('SMS «ребёнок добавлен» не ушло — ребёнок к аккаунту не добавляется, пароль не меняется, повтор сразу разрешён', async () => {
    const { db, sms, service, age, addSiblings } = setup()
    addSiblings()
    await service.give(admin, 'stu1', 'MOTHER')
    age(61_000)
    const [parent] = accountsOf(db)
    const hash = parent.passwordHash

    sms.next = { sent: false, reason: 'REJECTED' }
    const res = await service.give(admin, 'stu2', 'MOTHER')
    expect(res).toMatchObject({ sent: false, reason: 'REJECTED' })
    expect(parent.extraKidIds ?? []).toEqual([])
    expect(accountsOf(db, 'stu2')).toHaveLength(0)
    expect(parent.passwordHash).toBe(hash)
    expect(db.smsLog.at(-1)).toMatchObject({ status: 'FAILED', failReason: 'REJECTED' })

    sms.next = { sent: true } // сбой не занял паузу
    await expect(service.give(admin, 'stu2', 'MOTHER')).resolves.toMatchObject({ sent: true, outcome: 'LINKED' })
    expect(parent.extraKidIds).toEqual(['stu2'])
  })

  it('SMS ушло, а база не приняла запись — честный отказ SAVE_FAILED, ребёнок не добавлен, прежний пароль жив', async () => {
    const { db, sms, service, age, addSiblings } = setup()
    addSiblings()
    await service.give(admin, 'stu1', 'MOTHER')
    age(61_000)
    const [parent] = accountsOf(db)
    const hash = parent.passwordHash

    db.failUserWrites = true
    const res = await service.give(admin, 'stu2', 'MOTHER')
    db.failUserWrites = false

    expect(res).toMatchObject({ sent: false, reason: 'SAVE_FAILED' })
    expect(res.message).toContain('пароль')
    expect(parent.extraKidIds ?? []).toEqual([])
    expect(parent.passwordHash).toBe(hash)
    expect(db.smsLog.at(-1)).toMatchObject({ status: 'SENT', failReason: 'SAVE_FAILED' })
    expect(sms.outbox).toHaveLength(2)
  })

  it('SMS не подключены: ребёнок не добавляется, пароль не меняется, нажатие в журнале', async () => {
    const { db, sms, service, addSiblings } = setup()
    addSiblings()
    await service.give(admin, 'stu1', 'MOTHER')
    db.smsLog.length = 0
    sms.configured = false
    const res = await service.give(admin, 'stu2', 'MOTHER')
    expect(res).toMatchObject({ sent: false, reason: 'NOT_CONFIGURED' })
    expect(accountsOf(db, 'stu2')).toHaveLength(0)
    expect(db.smsLog).toEqual([expect.objectContaining({ status: 'FAILED', failReason: 'NOT_CONFIGURED', actorId: 'admin1' })])
  })
})

describe('ParentSmsService.give — аккаунты, которые уже есть', () => {
  const invited = async (over: Partial<UserRow> = {}): Promise<UserRow> => ({
    ...userBase, id: 'inv1', email: 'mama@gmail.com', passwordHash: await bcrypt.hash('old-password', 4), fullName: 'Дилафруз Р.',
    role: 'PARENT', phone: '992921234567', lastLoginAt: new Date(), ...over,
  })

  it('аккаунт, заведённый письмом-приглашением на этого ребёнка (тот же номер): «Дать доступ» шлёт логин и новый пароль, прежний закрыт', async () => {
    const { db, sms, service } = setup()
    db.users.push(await invited({ childId: 'stu1' }))
    const res = await service.give(admin, 'stu1', 'MOTHER')
    const acc = db.users.find((u) => u.id === 'inv1')!
    expect(res).toMatchObject({ sent: true, outcome: 'PASSWORD_RESET', account: { phone: '+992921234567', children: ['Али Рахимов'] } })
    expect(await bcrypt.compare('old-password', acc.passwordHash)).toBe(false)
    expect(await bcrypt.compare(sms.lastPassword(), acc.passwordHash)).toBe(true)
    expect(acc).toMatchObject({ email: 'mama@gmail.com', mustChangePassword: true })
    expect(sms.outbox).toHaveLength(1)
    expect(parents(db)).toHaveLength(1)
  })

  it('аккаунт с этим номером, заведённый на другого ребёнка школы, подхватывается: новый не создаётся, ребёнок добавляется, пароль новый', async () => {
    const { db, sms, service } = setup()
    db.students.push({ ...db.students[0], id: 'stu9', firstName: 'Бахтиёр', lastName: 'Рахимов' })
    db.users.push(await invited({ childId: 'stu9' }))
    const res = await service.give(admin, 'stu1', 'MOTHER')
    const acc = db.users.find((u) => u.id === 'inv1')!
    expect(res).toMatchObject({ sent: true, outcome: 'LINKED' })
    expect(parents(db)).toHaveLength(1)
    expect(acc).toMatchObject({ email: 'mama@gmail.com', childId: 'stu9', extraKidIds: ['stu1'], mustChangePassword: true })
    expect(await bcrypt.compare(sms.lastPassword(), acc.passwordHash)).toBe(true)
    expect(await bcrypt.compare('old-password', acc.passwordHash)).toBe(false)
  })

  it('аккаунт без основного ребёнка (его отвязали): ребёнок становится основным', async () => {
    const { db, service } = setup()
    db.users.push(await invited({ childId: null }))
    await service.give(admin, 'stu1', 'MOTHER')
    expect(db.users.find((u) => u.id === 'inv1')).toMatchObject({ childId: 'stu1' })
  })

  describe('старый аккаунт: входил родитель или нет — поведение одно, логин и новый пароль', () => {
    const legacy = (over: Partial<UserRow> = {}) => invited({ childId: 'stu9', lastLoginAt: null, ...over })
    const addStu9 = (db: FakeDb) => db.students.push({ ...db.students[0], id: 'stu9', firstName: 'Бахтиёр', lastName: 'Рахимов' })

    it.each([
      ['ни разу не входил', null],
      ['уже входил', new Date()],
    ])('родитель %s: ребёнок добавляется, в SMS уходит новый пароль, прежний закрыт, вход по номеру, смена при входе', async (_name, lastLoginAt) => {
      const { db, sms, service } = setup()
      addStu9(db)
      db.users.push(await legacy({ lastLoginAt }))
      db.refresh.push({ userId: 'inv1', revokedAt: null })

      const res = await service.give(admin, 'stu1', 'MOTHER')
      expect(res).toMatchObject({ sent: true, outcome: 'LINKED' })
      const password = sms.lastPassword()
      expect(sms.lastText()).toContain('Ребёнок Али добавлен в ваш аккаунт.')
      expect(sms.lastText()).not.toContain('пароль прежний')
      expect(smsParts(sms.lastText())).toBeLessThanOrEqual(SMS_MAX_PARTS)

      const acc = db.users.find((u) => u.id === 'inv1')!
      expect(await bcrypt.compare(password, acc.passwordHash)).toBe(true)
      expect(await bcrypt.compare('old-password', acc.passwordHash)).toBe(false)
      expect(acc).toMatchObject({ childId: 'stu9', extraKidIds: ['stu1'], mustChangePassword: true, phone: '+992921234567' })
      expect(db.refresh[0].revokedAt).not.toBeNull()
      expect(db.audit[0]).toMatchObject({ action: 'PASSWORD_CHANGE', diff: { outcome: 'LINKED' } })
      // пароля нет ни в ответе, ни в журналах
      expect(JSON.stringify([res, db.smsLog, db.audit])).not.toContain(password)
    })

    it('SMS не ушло: ребёнок не добавлен, пароль остаётся прежним', async () => {
      const { db, sms, service } = setup()
      addStu9(db)
      db.users.push(await legacy())
      sms.next = { sent: false, reason: 'REJECTED' }

      const res = await service.give(admin, 'stu1', 'MOTHER')
      const acc = db.users.find((u) => u.id === 'inv1')!
      expect(res).toMatchObject({ sent: false, reason: 'REJECTED' })
      expect(await bcrypt.compare('old-password', acc.passwordHash)).toBe(true)
      expect(acc.mustChangePassword).toBe(false)
      expect(acc.extraKidIds ?? []).toEqual([])
    })

    it('SMS с паролем ушло, а запись не удалась: честно «пароль не сохранён, нажмите ещё раз»', async () => {
      const { db, service } = setup()
      addStu9(db)
      db.users.push(await legacy())
      db.failUserWrites = true

      const res = await service.give(admin, 'stu1', 'MOTHER')
      expect(res).toMatchObject({ sent: false, reason: 'SAVE_FAILED' })
      expect(await bcrypt.compare('old-password', db.users.find((u) => u.id === 'inv1')!.passwordHash)).toBe(true)
    })
  })

  it('номер записан по-другому («+992 92 123 45 67»), но это тот же номер — аккаунт находится', async () => {
    const { db, service } = setup()
    db.students.push({ ...db.students[0], id: 'stu9', firstName: 'Бахтиёр' })
    db.users.push(await invited({ phone: '+992 92 123 45 67', childId: 'stu9' }))
    const res = await service.give(admin, 'stu1', 'MOTHER')
    expect(res.outcome).toBe('LINKED')
    expect(parents(db)).toHaveLength(1)
  })

  it('на номер уже два аккаунта (остались от прежних выдач): всегда выбирается один и тот же, третий не создаётся', async () => {
    const { db, service, age } = setup()
    db.students.push({ ...db.students[0], id: 'stu9', firstName: 'Бахтиёр' }, { ...db.students[0], id: 'stu8', firstName: 'Камол' })
    db.users.push(
      await invited({ id: 'newer', email: 'b@x.tj', childId: 'stu9', createdAt: new Date('2026-09-02') }),
      await invited({ id: 'older', email: 'a@x.tj', childId: 'stu8', createdAt: new Date('2026-09-01') }),
    )
    const res = await service.give(admin, 'stu1', 'MOTHER')
    expect(res.outcome).toBe('LINKED')
    expect(parents(db)).toHaveLength(2)
    expect(db.users.find((u) => u.id === 'older')!.extraKidIds).toEqual(['stu1']) // старейший
    expect(db.users.find((u) => u.id === 'newer')!.extraKidIds ?? []).toEqual([])

    // тому ребёнку, который уже на «новом» аккаунте, находится именно он, а не самый старый
    age(61_000)
    const res9 = await service.give(admin, 'stu9', 'MOTHER')
    expect(res9).toMatchObject({ sent: true, outcome: 'PASSWORD_RESET' })
    expect(parents(db)).toHaveLength(2)
  })

  it('из двух аккаунтов номера предпочитается действующий: отключённый не используется', async () => {
    const { db, service } = setup()
    db.students.push({ ...db.students[0], id: 'stu9', firstName: 'Бахтиёр' })
    db.users.push(
      await invited({ id: 'blocked', email: 'a@x.tj', childId: 'stu9', isActive: false, createdAt: new Date('2026-09-01') }),
      await invited({ id: 'active', email: 'b@x.tj', childId: 'stu9', createdAt: new Date('2026-09-02') }),
    )
    const res = await service.give(admin, 'stu1', 'MOTHER')
    expect(res.outcome).toBe('LINKED')
    expect(db.users.find((u) => u.id === 'active')!.extraKidIds).toEqual(['stu1'])
    expect(db.users.find((u) => u.id === 'blocked')!.extraKidIds ?? []).toEqual([])
  })

  it('отключённый аккаунт родителя не оживляется и ребёнок к нему не добавляется', async () => {
    const { db, sms, service } = setup()
    db.users.push(await invited({ childId: 'stu9', isActive: false }))
    await expect(service.give(admin, 'stu1', 'MOTHER')).rejects.toThrow(/заблокирован/)
    await expect(service.newPassword(admin, 'stu1', 'MOTHER')).rejects.toThrow(/заблокирован/)
    expect(db.users.find((u) => u.id === 'inv1')!.extraKidIds ?? []).toEqual([])
    expect(sms.outbox).toHaveLength(0)
  })
})

describe('ParentSmsService.newPassword — «Выдать новый пароль»', () => {
  it('новый пароль: прежний и пароль, который родитель выбрал сам, перестают работать, сессии закрыты, пароль уходит только по SMS', async () => {
    const { db, sms, service, age } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    const first = sms.lastPassword()
    const [parent] = accountsOf(db)
    parent.passwordHash = await bcrypt.hash('my-own-password', 4)
    parent.mustChangePassword = false
    parent.lastLoginAt = new Date()
    db.refresh.push({ userId: parent.id, revokedAt: null })

    age(61_000)
    const res = await service.newPassword(teacher, 'stu1', 'MOTHER')
    const second = sms.lastPassword()

    expect(res).toMatchObject({ sent: true, outcome: 'PASSWORD_RESET', phone: '+992921234567', account: { children: ['Али Рахимов'] } })
    expect(second).not.toBe(first)
    expect(parents(db)).toHaveLength(1)
    expect(await bcrypt.compare(second, parent.passwordHash)).toBe(true)
    expect(await bcrypt.compare(first, parent.passwordHash)).toBe(false)
    expect(await bcrypt.compare('my-own-password', parent.passwordHash)).toBe(false)
    expect(parent.mustChangePassword).toBe(true)
    expect(db.refresh[0].revokedAt).toBeInstanceOf(Date)
    expect(sms.lastText()).toContain('Логин: +992921234567')
    expect(JSON.stringify([res, db.smsLog, db.audit])).not.toContain(second)
    expect(db.audit.at(-1)).toMatchObject({ action: 'PASSWORD_CHANGE', entityId: parent.id })
    expect(db.audit.at(-1)!.diff).toMatchObject({ outcome: 'PASSWORD_RESET', phone: '+992•••••4567' })
  })

  it('для аккаунта с тремя детьми: пароль общий, дети остаются на аккаунте', async () => {
    const { db, sms, service, age, addSiblings } = setup()
    addSiblings()
    await service.give(admin, 'stu1', 'MOTHER')
    age(61_000)
    await service.give(admin, 'stu2', 'MOTHER')
    age(61_000)
    await service.give(admin, 'stu3', 'MOTHER')
    age(61_000)
    const res = await service.newPassword(admin, 'stu3', 'MOTHER')
    const [parent] = accountsOf(db, 'stu3')
    expect(res.outcome).toBe('PASSWORD_RESET')
    expect(await bcrypt.compare(sms.lastPassword(), parent.passwordHash)).toBe(true)
    expect(parent.extraKidIds).toEqual(['stu2', 'stu3'])
    expect(parents(db)).toHaveLength(1)
  })

  it('аккаунта на номер ещё нет — 409 с подсказкой «Дать доступ», SMS нет', async () => {
    const { db, sms, service } = setup()
    await expect(service.newPassword(admin, 'stu1', 'MOTHER')).rejects.toThrow(ConflictException)
    await expect(service.newPassword(admin, 'stu1', 'MOTHER')).rejects.toThrow(/Нажмите «Дать доступ»/)
    expect(sms.outbox).toHaveLength(0)
    expect(db.smsLog).toHaveLength(0)
  })

  it('аккаунт номера есть, но ребёнок в него ещё не добавлен — 409: пароль чужих детей этой кнопкой не меняется', async () => {
    const { db, sms, service } = setup()
    db.students.push({ ...db.students[0], id: 'stu9', firstName: 'Бахтиёр' })
    db.users.push({
      ...userBase, id: 'inv1', email: 'mama@gmail.com', passwordHash: 'keep', fullName: 'Мама', role: 'PARENT',
      phone: '+992921234567', childId: 'stu9',
    })
    await expect(service.newPassword(admin, 'stu1', 'MOTHER')).rejects.toThrow(/ещё не добавлен/)
    expect(db.users.find((u) => u.id === 'inv1')!.passwordHash).toBe('keep')
    expect(sms.outbox).toHaveLength(0)
  })

  it('SMS не ушло — пароль не меняется, сессии живы, повтор разрешён сразу', async () => {
    const { db, sms, service, age } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    const [parent] = accountsOf(db)
    const hash = parent.passwordHash
    db.refresh.push({ userId: parent.id, revokedAt: null })
    age(61_000)

    sms.next = { sent: false, reason: 'NETWORK' }
    const res = await service.newPassword(admin, 'stu1', 'MOTHER')
    expect(res).toMatchObject({ sent: false, reason: 'NETWORK' })
    expect(parent.passwordHash).toBe(hash)
    expect(db.refresh[0].revokedAt).toBeNull()

    sms.next = { sent: true }
    await expect(service.newPassword(admin, 'stu1', 'MOTHER')).resolves.toMatchObject({ sent: true, outcome: 'PASSWORD_RESET' })
  })

  it('SMS ушло, а база не приняла пароль — честный отказ SAVE_FAILED, прежний пароль жив', async () => {
    const { db, service, age } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    const [parent] = accountsOf(db)
    const hash = parent.passwordHash
    age(61_000)
    db.failUserWrites = true
    const res = await service.newPassword(admin, 'stu1', 'MOTHER')
    db.failUserWrites = false
    expect(res).toMatchObject({ sent: false, reason: 'SAVE_FAILED' })
    expect(res.message).toContain('не заработает')
    expect(parent.passwordHash).toBe(hash)
    expect(db.smsLog.at(-1)).toMatchObject({ status: 'SENT', failReason: 'SAVE_FAILED' })
  })

  it('SMS не подключены — пароль не трогается, нажатие в журнале', async () => {
    const { db, sms, service } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    const [parent] = accountsOf(db)
    const hash = parent.passwordHash
    db.smsLog.length = 0
    sms.configured = false
    const res = await service.newPassword(admin, 'stu1', 'MOTHER')
    expect(res).toMatchObject({ sent: false, reason: 'NOT_CONFIGURED' })
    expect(parent.passwordHash).toBe(hash)
    expect(db.smsLog).toEqual([expect.objectContaining({ status: 'FAILED', failReason: 'NOT_CONFIGURED' })])
  })

  it('номер в карточке поправили (первое SMS ушло не туда): аккаунт переезжает на новый номер и получает новый пароль', async () => {
    const { db, sms, service, age } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    const [parent] = accountsOf(db)
    age(61_000)
    db.students[0].motherPhone = '+992 98 000 11 22'

    const res = await service.newPassword(admin, 'stu1', 'MOTHER')
    expect(res).toMatchObject({ sent: true, outcome: 'PASSWORD_RESET', phone: '+992980001122' })
    expect(parents(db)).toHaveLength(1)
    expect(parent.phone).toBe('+992980001122')
    expect(sms.outbox.at(-1)!.to).toBe('+992980001122')
    expect(await bcrypt.compare(sms.lastPassword(), parent.passwordHash)).toBe(true)
  })

  it('номер в карточке поправили: статус показывает аккаунт на прежнем номере, «Дать доступ» шлёт новый пароль на номер из карточки и переносит вход', async () => {
    const { db, sms, service, age } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    const [parent] = accountsOf(db)
    age(61_000)
    db.students[0].motherPhone = '+992 98 000 11 22'

    const status = (await service.status(admin, 'stu1')).items[0]
    expect(status).toMatchObject({ hasAccount: true, linked: true, phone: '+992980001122', account: { phone: '+992921234567' } })
    await expect(service.give(admin, 'stu1', 'MOTHER')).resolves.toMatchObject({ sent: true, outcome: 'PASSWORD_RESET' })
    expect(sms.outbox).toHaveLength(2)
    expect(sms.outbox[1].to).toBe('+992980001122')
    expect(parent.phone).toBe('+992980001122')
    expect(await bcrypt.compare(sms.lastPassword(), parent.passwordHash)).toBe(true)
  })
})

describe('ParentSmsService — лимиты', () => {
  it('не чаще раза в минуту на номер: 429 SMS_TOO_SOON с retryAfter, SMS не уходит, пароль не меняется', async () => {
    const { db, sms, service } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    const [parent] = accountsOf(db)
    const hashBefore = parent.passwordHash

    const err = await service.newPassword(admin, 'stu1', 'MOTHER').catch((e) => e)
    expect(err).toBeInstanceOf(HttpException)
    expect(err.getStatus()).toBe(429)
    expect(err.getResponse()).toMatchObject({ code: 'SMS_TOO_SOON' })
    const wait = (err.getResponse() as any).retryAfter
    expect(wait).toBeGreaterThan(55)
    expect(wait).toBeLessThanOrEqual(60)
    expect(sms.outbox).toHaveLength(1)
    expect(parent.passwordHash).toBe(hashBefore)
  })

  it('через минуту снова можно', async () => {
    const { sms, service, age } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    age(61_000)
    await expect(service.newPassword(admin, 'stu1', 'MOTHER')).resolves.toMatchObject({ sent: true })
    expect(sms.outbox).toHaveLength(2)
  })

  it(`не больше ${SMS_DAILY_LIMIT} в сутки на номер: шестое — 429 SMS_DAILY_LIMIT, а через сутки снова можно`, async () => {
    const { db, sms, service, age } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    for (let i = 1; i < SMS_DAILY_LIMIT; i++) {
      age(61_000)
      await service.newPassword(admin, 'stu1', 'MOTHER')
    }
    age(61_000)
    expect(sms.outbox).toHaveLength(SMS_DAILY_LIMIT)

    const err = await service.newPassword(admin, 'stu1', 'MOTHER').catch((e) => e)
    expect(err.getStatus()).toBe(429)
    expect(err.getResponse()).toMatchObject({ code: 'SMS_DAILY_LIMIT' })
    expect((err.getResponse() as any).retryAfter).toBeGreaterThan(60)
    expect(sms.outbox).toHaveLength(SMS_DAILY_LIMIT)

    age(24 * 3600_000) // сутки прошли
    await expect(service.newPassword(admin, 'stu1', 'MOTHER')).resolves.toMatchObject({ sent: true })
    expect(db.smsLog.filter((r) => r.status === 'SENT')).toHaveLength(SMS_DAILY_LIMIT + 1)
  })

  it('пачка одновременных нажатий на один номер: проходит одно, остальные 429, аккаунт один', async () => {
    const { db, sms, service } = setup()
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => service.give(admin, 'stu1', 'MOTHER')))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(5)
    for (const r of rejected) expect(r.reason.getStatus()).toBe(429)
    expect(sms.outbox).toHaveLength(1)
    expect(parents(db)).toHaveLength(1)
  })
})

describe('ParentSmsService — права', () => {
  it('админ другой школы — 403 на всё, SMS не уходит', async () => {
    const { db, sms, service } = setup()
    const stranger: AuthUser = { sub: 'adm2', email: 'b@y.tj', role: 'ADMIN', kindergartenId: 'school-2' }
    await expect(service.give(stranger, 'stu1', 'MOTHER')).rejects.toThrow(ForbiddenException)
    await expect(service.newPassword(stranger, 'stu1', 'MOTHER')).rejects.toThrow(ForbiddenException)
    await expect(service.status(stranger, 'stu1')).rejects.toThrow(ForbiddenException)
    expect(sms.outbox).toHaveLength(0)
    expect(parents(db)).toHaveLength(0)
    expect(db.smsLog).toHaveLength(0)
  })

  it('учитель чужого класса — 403 и ничего не отправляется', async () => {
    const { db, sms, service, age } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    age(61_000)
    const other: AuthUser = { sub: 't2', email: 't2@x.tj', role: 'TEACHER', kindergartenId: SCHOOL, groupId: 'class-7b' }
    db.users.push({ ...userBase, id: 't2', email: 't2@x.tj', fullName: 'Другой', role: 'TEACHER', groupId: 'class-7b' })
    const sent = sms.outbox.length
    await expect(service.give(other, 'stu1', 'MOTHER')).rejects.toThrow(ForbiddenException)
    await expect(service.newPassword(other, 'stu1', 'MOTHER')).rejects.toThrow(ForbiddenException)
    await expect(service.status(other, 'stu1')).rejects.toThrow(ForbiddenException)
    expect(sms.outbox).toHaveLength(sent)
  })

  it('учитель без классов — 403', async () => {
    const { db, sms, service } = setup()
    db.users.push({ ...userBase, id: 't3', email: 't3@x.tj', fullName: 'Без классов', role: 'TEACHER' })
    const none: AuthUser = { sub: 't3', email: 't3@x.tj', role: 'TEACHER', kindergartenId: SCHOOL }
    await expect(service.give(none, 'stu1', 'MOTHER')).rejects.toThrow(ForbiddenException)
    await expect(service.newPassword(none, 'stu1', 'MOTHER')).rejects.toThrow(ForbiddenException)
    expect(sms.outbox).toHaveLength(0)
  })

  it('учитель, который ведёт класс (в том числе как преподаватель, не только основной), может', async () => {
    const { db, sms, service } = setup()
    db.users.push({
      ...userBase, id: 't4', email: 't4@x.tj', fullName: 'Гость', role: 'TEACHER', groupId: 'class-9', teachingGroups: [{ id: 'class-5a' }],
    })
    const guest: AuthUser = { sub: 't4', email: 't4@x.tj', role: 'TEACHER', kindergartenId: SCHOOL }
    await expect(service.give(guest, 'stu1', 'MOTHER')).resolves.toMatchObject({ sent: true })
    await expect(service.give(teacher, 'stu1', 'FATHER')).resolves.toMatchObject({ sent: true })
    expect(sms.outbox).toHaveLength(2)
  })

  it('учитель видит имена только детей своих классов, остальных — числом; администратор видит всех', async () => {
    const { service, age, addSiblings } = setup()
    addSiblings() // stu1, stu2 — 5а (учитель), stu3 — 7б (чужой класс)
    await service.give(admin, 'stu1', 'MOTHER')
    age(61_000)
    await service.give(admin, 'stu2', 'MOTHER')
    age(61_000)
    await service.give(admin, 'stu3', 'MOTHER')

    const asTeacher = (await service.status(teacher, 'stu1')).items[0]
    expect(asTeacher.account).toEqual({ phone: '+992921234567', children: ['Али Рахимов', 'Зарина Рахимова'], hiddenChildren: 1 })
    const asAdmin = (await service.status(admin, 'stu1')).items[0]
    expect(asAdmin.account).toEqual({
      phone: '+992921234567', children: ['Али Рахимов', 'Зарина Рахимова', 'Мария Рахимова'], hiddenChildren: 0,
    })
    // и в ответе на нажатие тоже
    age(61_000)
    const res = await service.give(teacher, 'stu1', 'MOTHER')
    expect(res.account).toMatchObject({ hiddenChildren: 1 })
    expect(JSON.stringify(res)).not.toContain('Мария')
  })

  it('нет такого ученика — 404', async () => {
    const { service } = setup()
    await expect(service.give(admin, 'nope', 'MOTHER')).rejects.toThrow(NotFoundException)
    await expect(service.newPassword(admin, 'nope', 'MOTHER')).rejects.toThrow(NotFoundException)
  })
})

describe('ParentSmsService — номер из карточки', () => {
  it('SMS уходит на номер из карточки ученика, а не на тот, что прислал клиент', async () => {
    const { sms, service } = setup()
    await service.give(admin, 'stu1', 'FATHER')
    expect(sms.outbox[0].to).toBe('+992937654321')
  })

  it('пустой номер («+992 » — заготовка поля) и мусор — 400 с понятной причиной, SMS нет', async () => {
    const { db, sms, service } = setup()
    db.students[0].motherPhone = '+992 '
    await expect(service.give(admin, 'stu1', 'MOTHER')).rejects.toThrow(/Не указан номер мамы/)
    db.students[0].motherPhone = null
    await expect(service.give(admin, 'stu1', 'MOTHER')).rejects.toThrow(/Не указан номер мамы/)
    db.students[0].fatherPhone = '+7 912 345 67 89'
    await expect(service.give(admin, 'stu1', 'FATHER')).rejects.toThrow(/указан неверно/)
    await expect(service.newPassword(admin, 'stu1', 'FATHER')).rejects.toThrow(/указан неверно/)
    expect(sms.outbox).toHaveLength(0)
    expect(db.smsLog).toHaveLength(0)
  })

  it('архивному ученику доступ не выдаётся', async () => {
    const { db, service } = setup()
    db.students[0].status = 'ARCHIVED'
    await expect(service.give(admin, 'stu1', 'MOTHER')).rejects.toThrow(BadRequestException)
    await expect(service.newPassword(admin, 'stu1', 'MOTHER')).rejects.toThrow(BadRequestException)
  })
})

describe('ParentSmsService.status', () => {
  it('до нажатия: номера есть, аккаунтов нет, кнопки доступны', async () => {
    const { service } = setup()
    const res = await service.status(admin, 'stu1')
    expect(res.configured).toBe(true)
    expect(res.items).toEqual([
      expect.objectContaining({
        relation: 'MOTHER', name: 'Дилафруз', phone: '+992921234567', hasAccount: false, linked: false, account: null,
        loggedIn: false, last: null, retryAfter: 0,
      }),
      expect.objectContaining({
        relation: 'FATHER', name: 'Рустам', phone: '+992937654321', hasAccount: false, linked: false, account: null, last: null,
      }),
    ])
  })

  it('после нажатия: когда, кто, чем закончилось; аккаунт и его дети; пауза; пароля нигде нет', async () => {
    const { db, sms, service } = setup()
    await service.give(teacher, 'stu1', 'MOTHER')
    const res = await service.status(admin, 'stu1')
    const mother = res.items[0]
    expect(mother).toMatchObject({
      hasAccount: true, linked: true, loggedIn: false,
      account: { phone: '+992921234567', children: ['Али Рахимов'], hiddenChildren: 0 },
      last: { ok: true, reason: null, by: 'Учитель Петрова' },
    })
    expect(mother.retryAfter).toBeGreaterThan(0)
    expect(res.items[1].last).toBeNull()
    expect(JSON.stringify(res)).not.toContain(sms.lastPassword())

    accountsOf(db)[0].lastLoginAt = new Date()
    expect((await service.status(admin, 'stu1')).items[0].loggedIn).toBe(true)
  })

  it('у другого ребёнка того же номера: аккаунт есть, но ребёнок ещё не добавлен — видно, чьи дети уже там', async () => {
    const { service, addSiblings } = setup()
    addSiblings()
    await service.give(admin, 'stu1', 'MOTHER')
    const second = (await service.status(admin, 'stu2')).items[0]
    expect(second).toMatchObject({ hasAccount: true, linked: false, account: { children: ['Али Рахимов'] } })
  })

  it('«не отправлено»: причина видна, сбой не держит паузу', async () => {
    const { sms, service } = setup()
    sms.configured = false
    await service.give(admin, 'stu1', 'MOTHER')
    sms.configured = true
    const res = await service.status(admin, 'stu1')
    expect(res.items[0].last).toMatchObject({ ok: false, reason: 'NOT_CONFIGURED' })
    expect(res.items[0].retryAfter).toBe(0)
  })

  it.each(['SAVE_FAILED', 'LINK_FAILED'] as const)('SMS ушло, но запись не сделана (%s) — в статусе это не «успех»', async (reason) => {
    const { db, service } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    db.smsLog[0].failReason = reason
    expect((await service.status(admin, 'stu1')).items[0].last).toMatchObject({ ok: false, reason })
  })

  it('неверный номер в карточке виден как есть, пустая заготовка — нет', async () => {
    const { db, service } = setup()
    db.students[0].motherPhone = '12345678'
    db.students[0].fatherPhone = '+992 '
    const [m, f] = (await service.status(admin, 'stu1')).items
    expect(m).toMatchObject({ phone: null, rawPhone: '12345678' })
    expect(f).toMatchObject({ phone: null, rawPhone: null })
  })
})
