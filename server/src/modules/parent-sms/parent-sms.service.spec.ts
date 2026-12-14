import { BadRequestException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common'
import bcrypt from 'bcryptjs'

import { ParentSmsService, SMS_DAILY_LIMIT, parentSmsEmail } from './parent-sms.service'
import { SMS_ONE_PART_LIMIT } from './parent-sms.text'
import { ClassAccessService } from '../class-access/class-access.service'
import type { AuthUser } from '../../common/types/jwt-payload'
import type { SmsDelivery } from '../push/sms-provider'

// Пароль хешируется по-настоящему (bcrypt, цена 10), а тесты по 5–6 нажатий подряд: на загруженной машине 5 секунд по умолчанию мало.
jest.setTimeout(30000)

/**
 * Состояние в памяти вместо Postgres: нужны сами правила (права, лимиты, порядок «SMS → пароль»).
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
  childId: string | null
  isActive: boolean
  lastLoginAt: Date | null
  mustChangePassword: boolean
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
    for (const [k, v] of Object.entries(where)) {
      const cur = (u as any)[k]
      if (v && typeof v === 'object' && 'not' in v) {
        if (cur === v.not) return false
      } else if (cur !== v) return false
    }
    return true
  }

  student = {
    findUnique: async ({ where }: any) => this.students.find((s) => s.id === where.id) ?? null,
  }
  user = {
    findUnique: async ({ where }: any) => this.users.find((u) => u.id === where.id) ?? null,
    findMany: async ({ where }: any) => this.users.filter((u) => this.match(u, where)),
    count: async ({ where }: any) => this.users.filter((u) => this.match(u, where)).length,
    update: async ({ where, data }: any) => {
      if (this.failUserWrites) throw new Error('db down')
      const u = this.users.find((x) => x.id === where.id)!
      Object.assign(u, data)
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
  /** Пароль последнего отправленного SMS. */
  lastPassword(): string {
    const m = /Parol: (\S+?)\. /.exec(this.outbox[this.outbox.length - 1].text)
    if (!m) throw new Error('в SMS нет пароля')
    return m[1]
  }
}

const SCHOOL = 'school-1'

const admin: AuthUser = { sub: 'admin1', email: 'a@x.tj', role: 'ADMIN', kindergartenId: SCHOOL }
const teacher: AuthUser = { sub: 't1', email: 't@x.tj', role: 'TEACHER', kindergartenId: SCHOOL, groupId: 'class-5a' }

function setup() {
  const db = new FakeDb()
  const sms = new FakeSms()
  db.users.push(
    { id: 'admin1', email: 'a@x.tj', passwordHash: 'x', fullName: 'Директор Иванов', role: 'ADMIN', phone: null, kindergartenId: SCHOOL, groupId: null, childId: null, isActive: true, lastLoginAt: null, mustChangePassword: false, teachingGroups: [] },
    { id: 't1', email: 't@x.tj', passwordHash: 'x', fullName: 'Учитель Петрова', role: 'TEACHER', phone: null, kindergartenId: SCHOOL, groupId: 'class-5a', childId: null, isActive: true, lastLoginAt: null, mustChangePassword: false, teachingGroups: [] },
  )
  db.students.push({
    id: 'stu1', firstName: 'Али', lastName: 'Рахимов', status: 'ACTIVE', groupId: 'class-5a', kindergartenId: SCHOOL,
    motherName: 'Дилафруз', motherPhone: '+992 92 123 45 67', fatherName: 'Рустам', fatherPhone: '+992 93 765 43 21',
  })
  const classAccess = new ClassAccessService(db as any)
  const service = new ParentSmsService(db as any, sms as any, classAccess)
  /** «Прошла минута»: старые нажатия больше не держат паузу. */
  const age = (ms: number) => db.smsLog.forEach((r) => (r.createdAt = new Date(r.createdAt.getTime() - ms)))
  return { db, sms, service, age }
}

const parentOf = (db: FakeDb, childId = 'stu1') => db.users.filter((u) => u.role === 'PARENT' && u.childId === childId)

describe('ParentSmsService.give', () => {
  it('создаёт аккаунт родителя, шлёт SMS с логином и паролем, пароль хранится только хешем и нигде не возвращается', async () => {
    const { db, sms, service } = setup()
    const res = await service.give(admin, 'stu1', 'MOTHER')

    expect(res).toMatchObject({ sent: true, relation: 'MOTHER', phone: '+992921234567', created: true })
    expect(sms.outbox).toHaveLength(1)
    expect(sms.outbox[0].to).toBe('+992921234567')
    const text = sms.outbox[0].text
    expect(text).toContain('Login: +992921234567')
    expect(text.length).toBeLessThanOrEqual(SMS_ONE_PART_LIMIT)

    const password = sms.lastPassword()
    expect(password).toMatch(/^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/) // 8 знаков без 0/o, 1/l/i

    const [parent] = parentOf(db)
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
    expect(db.audit[0].diff.phone).toBe('+992•••••4567') // номер в аудите замаскирован
  })

  it('«папа» — отдельный аккаунт со своим номером', async () => {
    const { db, sms, service } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    sms.outbox.length = 0
    const res = await service.give(admin, 'stu1', 'FATHER')
    expect(res).toMatchObject({ sent: true, phone: '+992937654321', created: true })
    expect(parentOf(db)).toHaveLength(2)
    expect(sms.outbox[0].to).toBe('+992937654321')
  })

  it('повторное нажатие даёт НОВЫЙ пароль: старый перестаёт работать, аккаунт тот же, сессии закрыты', async () => {
    const { db, sms, service, age } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    const first = sms.lastPassword()
    const [parent] = parentOf(db)
    // родитель вошёл и сменил пароль на свой; у него открыта сессия
    parent.passwordHash = await bcrypt.hash('my-own-password', 4)
    parent.mustChangePassword = false
    parent.lastLoginAt = new Date()
    db.refresh.push({ userId: parent.id, revokedAt: null })

    age(61_000)
    const res = await service.give(teacher, 'stu1', 'MOTHER')
    const second = sms.lastPassword()

    expect(res).toMatchObject({ sent: true, created: false })
    expect(second).not.toBe(first)
    expect(parentOf(db)).toHaveLength(1)
    expect(await bcrypt.compare(second, parent.passwordHash)).toBe(true)
    expect(await bcrypt.compare(first, parent.passwordHash)).toBe(false)
    expect(await bcrypt.compare('my-own-password', parent.passwordHash)).toBe(false)
    expect(parent.mustChangePassword).toBe(true)
    expect(db.refresh[0].revokedAt).toBeInstanceOf(Date)
  })

  describe('порядок: сначала SMS, потом пароль', () => {
    it('SMS не подключены — пароль и аккаунты не трогаются, причина понятная, нажатие в журнале', async () => {
      const { db, sms, service } = setup()
      await service.give(admin, 'stu1', 'MOTHER')
      const [parent] = parentOf(db)
      const hashBefore = parent.passwordHash
      db.smsLog.length = 0
      sms.configured = false

      const res = await service.give(admin, 'stu1', 'MOTHER')

      expect(res).toMatchObject({ sent: false, reason: 'NOT_CONFIGURED' })
      expect(res.message).toContain('SMS пока не подключены')
      expect(parent.passwordHash).toBe(hashBefore)
      expect(db.smsLog).toHaveLength(1)
      expect(db.smsLog[0]).toMatchObject({ status: 'FAILED', failReason: 'NOT_CONFIGURED', actorId: 'admin1' })
    })

    it('SMS не подключены у нового родителя — аккаунт не создаётся', async () => {
      const { db, sms, service } = setup()
      sms.configured = false
      const res = await service.give(admin, 'stu1', 'MOTHER')
      expect(res.sent).toBe(false)
      expect(parentOf(db)).toHaveLength(0)
    })

    it.each([
      ['REJECTED', 'не принял'],
      ['NETWORK', 'связаться'],
    ] as const)('провайдер ответил %s — пароль не меняется, повтор разрешён сразу (не тратит лимит)', async (reason, word) => {
      const { db, sms, service } = setup()
      await service.give(admin, 'stu1', 'MOTHER')
      const [parent] = parentOf(db)
      const hashBefore = parent.passwordHash
      const sentBefore = sms.outbox.length
      db.smsLog.forEach((r) => (r.createdAt = new Date(Date.now() - 120_000))) // пауза после первого прошла

      sms.next = { sent: false, reason }
      const res = await service.give(admin, 'stu1', 'MOTHER')
      expect(res).toMatchObject({ sent: false, reason })
      expect(res.message).toContain(word)
      expect(parent.passwordHash).toBe(hashBefore)
      expect(sms.outbox).toHaveLength(sentBefore)
      expect(db.smsLog.at(-1)).toMatchObject({ status: 'FAILED', failReason: reason })

      // сразу повторяем: сбой не занял паузу
      sms.next = { sent: true }
      const again = await service.give(admin, 'stu1', 'MOTHER')
      expect(again.sent).toBe(true)
      expect(parent.passwordHash).not.toBe(hashBefore)
    })

    it('SMS ушло, а база не приняла пароль — честный отказ, старый пароль жив, нажатие помечено', async () => {
      const { db, sms, service } = setup()
      await service.give(admin, 'stu1', 'MOTHER')
      const [parent] = parentOf(db)
      const hashBefore = parent.passwordHash
      db.smsLog.forEach((r) => (r.createdAt = new Date(Date.now() - 120_000)))

      db.failUserWrites = true
      const res = await service.give(admin, 'stu1', 'MOTHER')
      db.failUserWrites = false

      expect(res).toMatchObject({ sent: false, reason: 'SAVE_FAILED' })
      expect(res.message).toContain('не заработает')
      expect(parent.passwordHash).toBe(hashBefore)
      expect(db.smsLog.at(-1)).toMatchObject({ status: 'SENT', failReason: 'SAVE_FAILED' })
      expect(sms.outbox).toHaveLength(2) // SMS всё-таки ушло: об этом и говорим
    })
  })

  describe('лимиты', () => {
    it('не чаще раза в минуту на номер: 429 SMS_TOO_SOON с retryAfter, SMS не уходит, пароль не меняется', async () => {
      const { db, sms, service } = setup()
      await service.give(admin, 'stu1', 'MOTHER')
      const [parent] = parentOf(db)
      const hashBefore = parent.passwordHash

      const err = await service.give(admin, 'stu1', 'MOTHER').catch((e) => e)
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
      await expect(service.give(admin, 'stu1', 'MOTHER')).resolves.toMatchObject({ sent: true })
      expect(sms.outbox).toHaveLength(2)
    })

    it(`не больше ${SMS_DAILY_LIMIT} в сутки на номер: шестое — 429 SMS_DAILY_LIMIT, а через сутки снова можно`, async () => {
      const { db, sms, service, age } = setup()
      for (let i = 0; i < SMS_DAILY_LIMIT; i++) {
        await service.give(admin, 'stu1', 'MOTHER')
        age(61_000)
      }
      expect(sms.outbox).toHaveLength(SMS_DAILY_LIMIT)

      const err = await service.give(admin, 'stu1', 'MOTHER').catch((e) => e)
      expect(err.getStatus()).toBe(429)
      expect(err.getResponse()).toMatchObject({ code: 'SMS_DAILY_LIMIT' })
      expect((err.getResponse() as any).retryAfter).toBeGreaterThan(60)
      expect(sms.outbox).toHaveLength(SMS_DAILY_LIMIT)

      age(24 * 3600_000) // сутки прошли
      await expect(service.give(admin, 'stu1', 'MOTHER')).resolves.toMatchObject({ sent: true })
      expect(db.smsLog.filter((r) => r.status === 'SENT')).toHaveLength(SMS_DAILY_LIMIT + 1)
    })

    it('лимит на НОМЕР, а не на ученика: один номер у двух детей делит одну паузу', async () => {
      const { db, service } = setup()
      db.students.push({ ...db.students[0], id: 'stu2', firstName: 'Зарина' })
      await service.give(admin, 'stu1', 'MOTHER')
      const err = await service.give(admin, 'stu2', 'MOTHER').catch((e) => e)
      expect(err.getResponse()).toMatchObject({ code: 'SMS_TOO_SOON' })
    })

    it('пачка одновременных нажатий на один номер: проходит одно, остальные 429', async () => {
      const { sms, service } = setup()
      const results = await Promise.allSettled(Array.from({ length: 6 }, () => service.give(admin, 'stu1', 'MOTHER')))
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      expect(rejected).toHaveLength(5)
      for (const r of rejected) expect(r.reason.getStatus()).toBe(429)
      expect(sms.outbox).toHaveLength(1)
    })
  })

  describe('права', () => {
    it('админ другой школы — 403, SMS не уходит', async () => {
      const { db, sms, service } = setup()
      const stranger: AuthUser = { sub: 'adm2', email: 'b@y.tj', role: 'ADMIN', kindergartenId: 'school-2' }
      await expect(service.give(stranger, 'stu1', 'MOTHER')).rejects.toThrow(ForbiddenException)
      await expect(service.status(stranger, 'stu1')).rejects.toThrow(ForbiddenException)
      expect(sms.outbox).toHaveLength(0)
      expect(parentOf(db)).toHaveLength(0)
      expect(db.smsLog).toHaveLength(0)
    })

    it('учитель чужого класса — 403 и ничего не отправляется', async () => {
      const { db, sms, service } = setup()
      const other: AuthUser = { sub: 't2', email: 't2@x.tj', role: 'TEACHER', kindergartenId: SCHOOL, groupId: 'class-7b' }
      db.users.push({ ...db.users[1], id: 't2', email: 't2@x.tj', groupId: 'class-7b' })
      await expect(service.give(other, 'stu1', 'MOTHER')).rejects.toThrow(ForbiddenException)
      await expect(service.status(other, 'stu1')).rejects.toThrow(ForbiddenException)
      expect(sms.outbox).toHaveLength(0)
      expect(db.smsLog).toHaveLength(0)
    })

    it('учитель без классов — 403', async () => {
      const { db, sms, service } = setup()
      db.users.push({ ...db.users[1], id: 't3', email: 't3@x.tj', groupId: null })
      const none: AuthUser = { sub: 't3', email: 't3@x.tj', role: 'TEACHER', kindergartenId: SCHOOL }
      await expect(service.give(none, 'stu1', 'MOTHER')).rejects.toThrow(ForbiddenException)
      expect(sms.outbox).toHaveLength(0)
    })

    it('учитель, который ведёт класс (в том числе как преподаватель, не только основной), может', async () => {
      const { db, sms, service } = setup()
      db.users.push({ ...db.users[1], id: 't4', email: 't4@x.tj', groupId: 'class-9', teachingGroups: [{ id: 'class-5a' }] })
      const guest: AuthUser = { sub: 't4', email: 't4@x.tj', role: 'TEACHER', kindergartenId: SCHOOL }
      await expect(service.give(guest, 'stu1', 'MOTHER')).resolves.toMatchObject({ sent: true })
      await expect(service.give(teacher, 'stu1', 'FATHER')).resolves.toMatchObject({ sent: true })
      expect(sms.outbox).toHaveLength(2)
    })

    it('нет такого ученика — 404', async () => {
      const { service } = setup()
      await expect(service.give(admin, 'nope', 'MOTHER')).rejects.toThrow(NotFoundException)
    })
  })

  describe('номер из карточки', () => {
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
      expect(sms.outbox).toHaveLength(0)
      expect(db.smsLog).toHaveLength(0)
    })

    it('архивному ученику доступ не выдаётся', async () => {
      const { db, service } = setup()
      db.students[0].status = 'ARCHIVED'
      await expect(service.give(admin, 'stu1', 'MOTHER')).rejects.toThrow(BadRequestException)
    })
  })

  describe('аккаунты', () => {
    it('аккаунт, заведённый письмом-приглашением (тот же номер), переиспользуется: почта остаётся, пароль заменяется', async () => {
      const { db, sms, service } = setup()
      db.users.push({
        id: 'inv1', email: 'mama@gmail.com', passwordHash: await bcrypt.hash('old-password', 4), fullName: 'Дилафруз Р.', role: 'PARENT',
        phone: '992921234567', kindergartenId: SCHOOL, groupId: null, childId: 'stu1', isActive: true, lastLoginAt: new Date(), mustChangePassword: false, teachingGroups: [],
      })
      const res = await service.give(admin, 'stu1', 'MOTHER')
      const [p] = parentOf(db)
      expect(res).toMatchObject({ sent: true, created: false })
      expect(parentOf(db)).toHaveLength(1)
      expect(p).toMatchObject({ id: 'inv1', email: 'mama@gmail.com', phone: '+992921234567', mustChangePassword: true })
      expect(await bcrypt.compare(sms.lastPassword(), p.passwordHash)).toBe(true)
      expect(await bcrypt.compare('old-password', p.passwordHash)).toBe(false)
    })

    it('мама сменила номер в карточке: тот же аккаунт получает новый номер и пароль', async () => {
      const { db, sms, service, age } = setup()
      await service.give(admin, 'stu1', 'MOTHER')
      age(61_000)
      db.students[0].motherPhone = '+992 98 000 11 22'
      const res = await service.give(admin, 'stu1', 'MOTHER')
      expect(res).toMatchObject({ sent: true, created: false, phone: '+992980001122' })
      expect(parentOf(db)).toHaveLength(1)
      expect(parentOf(db)[0].phone).toBe('+992980001122')
      expect(sms.outbox.at(-1)!.to).toBe('+992980001122')
    })

    it('отключённый аккаунт родителя не оживляется SMS', async () => {
      const { db, sms, service } = setup()
      await service.give(admin, 'stu1', 'MOTHER')
      parentOf(db)[0].isActive = false
      db.smsLog.length = 0
      await expect(service.give(admin, 'stu1', 'MOTHER')).rejects.toThrow(/заблокирован/)
      expect(sms.outbox).toHaveLength(1)
    })

    it('один номер у двух детей: два аккаунта (аккаунт = один ребёнок), в SMS второго — имя ребёнка, пароли разные', async () => {
      const { db, sms, service, age } = setup()
      db.students.push({ ...db.students[0], id: 'stu2', firstName: 'Зарина', groupId: 'class-5a' })

      await service.give(admin, 'stu1', 'MOTHER')
      const firstPassword = sms.lastPassword()
      expect(sms.outbox[0].text).not.toContain('Ali') // первому ребёнку имя не нужно
      age(61_000)

      await service.give(admin, 'stu2', 'MOTHER')
      const secondPassword = sms.lastPassword()
      expect(sms.outbox[1].text).toContain('Zarina')
      expect(secondPassword).not.toBe(firstPassword)

      const a = parentOf(db, 'stu1')[0]
      const b = parentOf(db, 'stu2')[0]
      expect(a.id).not.toBe(b.id)
      expect(a.phone).toBe(b.phone)
      // вход по номеру выбирает аккаунт по паролю (так работает AuthService.login)
      expect(await bcrypt.compare(firstPassword, a.passwordHash)).toBe(true)
      expect(await bcrypt.compare(firstPassword, b.passwordHash)).toBe(false)
      expect(await bcrypt.compare(secondPassword, b.passwordHash)).toBe(true)
      expect(await bcrypt.compare(secondPassword, a.passwordHash)).toBe(false)
    })

    it('аккаунт чужой школы с тем же номером не трогается', async () => {
      const { db, service, age } = setup()
      db.users.push({
        id: 'other', email: 'x@other.tj', passwordHash: 'untouched', fullName: 'Другой', role: 'PARENT',
        phone: '+992921234567', kindergartenId: 'school-2', groupId: null, childId: 'stuX', isActive: true, lastLoginAt: null, mustChangePassword: false, teachingGroups: [],
      })
      await service.give(admin, 'stu1', 'MOTHER')
      age(61_000)
      await service.give(admin, 'stu1', 'MOTHER')
      expect(db.users.find((u) => u.id === 'other')!.passwordHash).toBe('untouched')
    })
  })
})

describe('ParentSmsService.status', () => {
  it('до нажатия: номера есть, аккаунтов нет, кнопки доступны', async () => {
    const { service } = setup()
    const res = await service.status(admin, 'stu1')
    expect(res.configured).toBe(true)
    expect(res.items).toEqual([
      expect.objectContaining({ relation: 'MOTHER', name: 'Дилафруз', phone: '+992921234567', hasAccount: false, loggedIn: false, last: null, retryAfter: 0 }),
      expect.objectContaining({ relation: 'FATHER', name: 'Рустам', phone: '+992937654321', hasAccount: false, last: null }),
    ])
  })

  it('после нажатия: когда, кто, чем закончилось; есть аккаунт; пауза; пароля нигде нет', async () => {
    const { db, sms, service } = setup()
    await service.give(teacher, 'stu1', 'MOTHER')
    const res = await service.status(admin, 'stu1')
    const mother = res.items[0]
    expect(mother).toMatchObject({ hasAccount: true, loggedIn: false, last: { ok: true, reason: null, by: 'Учитель Петрова' } })
    expect(mother.retryAfter).toBeGreaterThan(0)
    expect(res.items[1].last).toBeNull()
    expect(JSON.stringify(res)).not.toContain(sms.lastPassword())

    parentOf(db)[0].lastLoginAt = new Date()
    expect((await service.status(admin, 'stu1')).items[0].loggedIn).toBe(true)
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

  it('SMS ушло, но пароль не сохранён — в статусе это не «успех»', async () => {
    const { db, service } = setup()
    await service.give(admin, 'stu1', 'MOTHER')
    db.smsLog[0].failReason = 'SAVE_FAILED'
    expect((await service.status(admin, 'stu1')).items[0].last).toMatchObject({ ok: false, reason: 'SAVE_FAILED' })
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
