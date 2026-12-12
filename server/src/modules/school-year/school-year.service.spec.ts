import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common'

import { SchoolYearService, ALREADY_DONE_DAYS, type TransitionInput } from './school-year.service'
import type { AuthUser } from '../../common/types/jwt-payload'

// Остальные тесты — про правила перевода, а не про дату: окно «август–сентябрь» открыто на всё время (см. school-year.season.ts).
process.env.SCHOOL_YEAR_TRANSITION_ANYTIME = 'true'

/**
 * База в памяти вместо Postgres: нужны сами правила перевода (что с чем происходит, что откатывается).
 * `$transaction` делает снимок и при ошибке возвращает всё как было — как настоящая транзакция.
 * Настоящая база проверяется отдельным живым прогоном.
 */
interface G {
  id: string
  name: string
  kindergartenId: string
  isActive: boolean
  gradeNumber: number | null
  gradeLabel: string | null
  ageRange: string
  capacity: number
  color: string
  monthlyFee: number
  fixedMonthlyExpense: number
}
interface S {
  id: string
  firstName: string
  lastName: string
  middleName: string | null
  groupId: string
  kindergartenId: string
  status: 'ACTIVE' | 'ON_HOLD' | 'ARCHIVED'
  archivedAt: Date | null
}
interface Audit {
  actorId: string
  action: string
  entity: string
  entityId: string | null
  diff: any
  createdAt: Date
}

class FakeDb {
  groups: G[] = []
  students: S[] = []
  audit: Audit[] = []
  seq = 0
  /** Имя группы, на которой update должен упасть (проверка отката). */
  failOnUpdateOf: string | null = null

  addGroup(id: string, name: string, kg = 'k1', extra: Partial<G> = {}) {
    this.groups.push({
      id, name, kindergartenId: kg, isActive: true, gradeNumber: null, gradeLabel: null,
      ageRange: '', capacity: 25, color: '#0D7A7C', monthlyFee: 100, fixedMonthlyExpense: 50, ...extra,
    })
  }
  addStudent(id: string, groupId: string, status: S['status'] = 'ACTIVE', kg = 'k1') {
    this.students.push({ id, firstName: 'Али', lastName: `Ф${id}`, middleName: null, groupId, kindergartenId: kg, status, archivedAt: null })
  }
  groupOf(id: string) { return this.groups.find((g) => g.id === id)! }
  studentOf(id: string) { return this.students.find((s) => s.id === id)! }
  names(kg = 'k1') { return this.groups.filter((g) => g.kindergartenId === kg && g.isActive).map((g) => g.name).sort() }

  private matchStatus(cond: any, status: string) {
    if (!cond) return true
    if (cond.in) return cond.in.includes(status)
    if (cond.not) return status !== cond.not
    return status === cond
  }

  /** Клиент, который видит и сервис, и транзакция. */
  client(): any {
    const self = this
    return {
      group: {
        findMany: async ({ where, select }: any) => {
          const rows = self.groups.filter((g) => {
            if (where.kindergartenId !== undefined && g.kindergartenId !== where.kindergartenId) return false
            if (where.isActive !== undefined && g.isActive !== where.isActive) return false
            if (where.id?.in && !where.id.in.includes(g.id)) return false
            return true
          })
          return rows
            .map((g) => {
              const out: any = { ...g }
              if (select?.students) {
                out.students = self.students
                  .filter((s) => s.groupId === g.id && self.matchStatus(select.students.where?.status, s.status))
                  .sort((a, b) => a.lastName.localeCompare(b.lastName))
                  .map((s) => ({ ...s }))
              }
              return out
            })
            .sort((a, b) => a.name.localeCompare(b.name))
        },
        create: async ({ data }: any) => {
          const g: G = {
            gradeNumber: null, gradeLabel: null, ...data, id: `new${++self.seq}`,
            monthlyFee: Number(data.monthlyFee ?? 0), fixedMonthlyExpense: Number(data.fixedMonthlyExpense ?? 0),
          }
          self.groups.push(g)
          return { id: g.id, name: g.name }
        },
        update: async ({ where, data }: any) => {
          const g = self.groups.find((x) => x.id === where.id)
          if (!g) throw new Error('no group')
          if (self.failOnUpdateOf && g.name === self.failOnUpdateOf) throw new Error('boom')
          Object.assign(g, data)
          return g
        },
      },
      student: {
        updateMany: async ({ where, data }: any) => {
          let count = 0
          for (const s of self.students) {
            if (where.kindergartenId !== undefined && s.kindergartenId !== where.kindergartenId) continue
            if (where.id?.in && !where.id.in.includes(s.id)) continue
            if (where.groupId?.in && !where.groupId.in.includes(s.groupId)) continue
            if (where.status && !self.matchStatus(where.status, s.status)) continue
            Object.assign(s, data)
            count++
          }
          return { count }
        },
      },
      auditLog: {
        create: async ({ data }: any) => {
          self.audit.push({ ...data, createdAt: new Date() })
          return data
        },
        findFirst: async ({ where }: any) => {
          const rows = self.audit
            .filter((a) => a.entity === where.entity && a.entityId === where.entityId && a.createdAt >= where.createdAt.gte)
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          return rows[0] ? { createdAt: rows[0].createdAt } : null
        },
      },
      $queryRaw: async () => [{ locked: 1 }],
    }
  }

  prisma(): any {
    const self = this
    const c = this.client()
    return {
      ...c,
      $transaction: async (cb: (tx: any) => Promise<unknown>) => {
        const snap = JSON.stringify({ g: self.groups, s: self.students, a: self.audit })
        try {
          return await cb(self.client())
        } catch (err) {
          const back = JSON.parse(snap)
          self.groups = back.g
          self.students = back.s.map((x: any) => ({ ...x, archivedAt: x.archivedAt ? new Date(x.archivedAt) : null }))
          self.audit = back.a.map((x: any) => ({ ...x, createdAt: new Date(x.createdAt) }))
          throw err
        }
      },
    }
  }
}

const admin: AuthUser = { sub: 'admin', email: 'a@school.tj', role: 'ADMIN', kindergartenId: 'k1', groupId: null, childId: null }

function setup() {
  const db = new FakeDb()
  const redis = { delByPattern: jest.fn().mockResolvedValue(undefined) }
  const service = new SchoolYearService(db.prisma(), redis as any)
  // школа k1: 1А(2), 4Б(1), 5Б(2), 11А(2), 11Б(1), «Кружок»; чужая школа k2: 1А, 11А
  db.addGroup('g1a', '1А'); db.addStudent('a1', 'g1a'); db.addStudent('a2', 'g1a')
  db.addGroup('g4b', '4Б', 'k1', { color: '#111111' }); db.addStudent('b1', 'g4b')
  db.addGroup('g5b', '5Б'); db.addStudent('c1', 'g5b'); db.addStudent('c2', 'g5b')
  db.addGroup('g11a', '11А'); db.addStudent('d1', 'g11a'); db.addStudent('d2', 'g11a', 'ON_HOLD')
  db.addGroup('g11b', '11Б'); db.addStudent('e1', 'g11b'); db.addStudent('e0', 'g11b', 'ARCHIVED')
  db.addGroup('gk', 'Кружок'); db.addStudent('k1s', 'gk')
  db.addGroup('x1a', '1А', 'k2'); db.addStudent('z1', 'x1a', 'ACTIVE', 'k2')
  db.addGroup('x11a', '11А', 'k2'); db.addStudent('z2', 'x11a', 'ACTIVE', 'k2')
  return { db, redis, service }
}

async function input(service: SchoolYearService, patch: Partial<TransitionInput> = {}): Promise<TransitionInput> {
  const p = await service.preview(admin, {})
  return { lastGrade: 11, createFirstGrade: true, repeatStudentIds: [], fingerprint: p.fingerprint, ...patch }
}

describe('SchoolYearService.preview — просмотр', () => {
  it('показывает, что станет с каждым классом, и ничего не меняет', async () => {
    const { db, service } = setup()
    const before = JSON.stringify([db.groups, db.students, db.audit])
    const p = await service.preview(admin, {})
    expect(JSON.stringify([db.groups, db.students, db.audit])).toBe(before)

    const by = Object.fromEntries(p.classes.map((c) => [c.name, c]))
    expect(by['1А']).toMatchObject({ action: 'PROMOTE', newName: '2А' })
    expect(by['5Б']).toMatchObject({ action: 'PROMOTE', newName: '6Б' })
    expect(by['11А']).toMatchObject({ action: 'GRADUATE' })
    expect(by['Кружок']).toMatchObject({ action: 'KEEP' })
    expect(p.classes.map((c) => c.name)).not.toContain('2А') // чужая школа в просмотр не попадает
    expect(p.totals).toEqual({ promotedClasses: 3, promotedStudents: 5, graduatedClasses: 2, graduatedStudents: 3, keptClasses: 1 })
    expect(p.newClasses.map((n) => n.name)).toEqual(['1А'])
    expect(p.alreadyDoneAt).toBeNull()
    expect(typeof p.fingerprint).toBe('string')
  })

  it('последняя параллель и «первые классы» настраиваются', async () => {
    const { service } = setup()
    const p = await service.preview(admin, { lastGrade: 5, createFirstGrade: false })
    expect(p.classes.find((c) => c.name === '5Б')!.action).toBe('GRADUATE')
    expect(p.classes.find((c) => c.name === '11А')!.action).toBe('KEEP')
    expect(p.newClasses).toEqual([])
  })

  it.each([0, 12, 3.5, NaN])('последний класс %s — отказ', async (n) => {
    const { service } = setup()
    await expect(service.preview(admin, { lastGrade: n })).rejects.toBeInstanceOf(BadRequestException)
  })
})

describe('SchoolYearService.apply — перевод', () => {
  it('1А→2А, 4Б→5Б, 5Б→6Б; 11 класс выпускается и скрывается; ученики остаются в своих классах', async () => {
    const { db, service } = setup()
    const res = await service.apply(admin, await input(service))

    expect(res).toMatchObject({ promotedClasses: 3, graduatedClasses: 2, graduatedStudents: 3, repeatedStudents: 0 })
    expect(db.groupOf('g1a').name).toBe('2А')
    expect(db.groupOf('g4b').name).toBe('5Б')
    expect(db.groupOf('g5b').name).toBe('6Б')
    expect(db.groupOf('gk').name).toBe('Кружок')
    // ученики остались там же, где были
    expect(db.studentOf('a1').groupId).toBe('g1a')
    expect(db.studentOf('c2').groupId).toBe('g5b')
    // выпуск
    const year = new Date().getFullYear()
    expect(db.groupOf('g11a')).toMatchObject({ isActive: false, name: `11А (выпуск ${year})` })
    expect(db.groupOf('g11b')).toMatchObject({ isActive: false, name: `11Б (выпуск ${year})` })
    for (const id of ['d1', 'd2', 'e1']) {
      expect(db.studentOf(id).status).toBe('ARCHIVED')
      expect(db.studentOf(id).archivedAt).toBeInstanceOf(Date)
    }
    // уже выпущенный раньше не получил новую дату
    expect(db.studentOf('e0').archivedAt).toBeNull()
  })

  it('создаёт пустой «1А» для новых первоклассников с цветом и вместимостью прежнего', async () => {
    const { db, service } = setup()
    const res = await service.apply(admin, await input(service))
    expect(res.createdClasses).toHaveLength(1)
    const created = db.groupOf(res.createdClasses[0].id)
    expect(created).toMatchObject({ name: '1А', kindergartenId: 'k1', isActive: true, capacity: 25, color: '#0D7A7C', monthlyFee: 100 })
    expect(db.students.filter((s) => s.groupId === created.id)).toHaveLength(0)
    expect(db.names()).toEqual(['1А', '2А', '5Б', '6Б', 'Кружок'])
  })

  it('без галочки «создать первые классы» ничего не создаётся', async () => {
    const { db, service } = setup()
    const res = await service.apply(admin, await input(service, { createFirstGrade: false }))
    expect(res.createdClasses).toEqual([])
    expect(db.names()).toEqual(['2А', '5Б', '6Б', 'Кружок'])
  })

  it('чужая школа не меняется вообще', async () => {
    const { db, service } = setup()
    await service.apply(admin, await input(service))
    expect(db.groupOf('x1a')).toMatchObject({ name: '1А', isActive: true })
    expect(db.groupOf('x11a')).toMatchObject({ name: '11А', isActive: true })
    expect(db.studentOf('z2').status).toBe('ACTIVE')
  })

  it('поля gradeNumber/gradeLabel сдвигаются у тех, у кого они заданы', async () => {
    const { db, service } = setup()
    Object.assign(db.groupOf('g5b'), { gradeNumber: 5, gradeLabel: '5Б' })
    await service.apply(admin, await input(service))
    expect(db.groupOf('g5b')).toMatchObject({ name: '6Б', gradeNumber: 6, gradeLabel: '6Б' })
  })

  it('оставленный на второй год переходит в «свой» класс; нет такого — создаётся пустой', async () => {
    const { db, service } = setup()
    // c1 из 5Б остаётся в пятом: после сдвига «5Б» — это бывший 4Б
    // d1 из 11А остаётся в 11: бывшего 10А нет, поэтому создаётся новый «11А»
    const res = await service.apply(admin, await input(service, { repeatStudentIds: ['c1', 'd1'] }))
    expect(res.repeatedStudents).toBe(2)
    expect(db.studentOf('c1').groupId).toBe('g4b')
    expect(db.groupOf('g4b').name).toBe('5Б')
    const d1 = db.studentOf('d1')
    expect(d1).toMatchObject({ status: 'ACTIVE', archivedAt: null })
    const home = db.groupOf(d1.groupId)
    expect(home).toMatchObject({ name: '11А', isActive: true })
    expect(res.createdClasses.map((c) => c.id)).toContain(home.id)
    // остальные ученики 11А всё равно выпущены
    expect(db.studentOf('d2').status).toBe('ARCHIVED')
  })

  it('второгодник первого класса и «первоклассники» делят один новый «1А»', async () => {
    const { db, service } = setup()
    const res = await service.apply(admin, await input(service, { repeatStudentIds: ['a1'] }))
    expect(res.createdClasses).toHaveLength(1)
    expect(db.studentOf('a1').groupId).toBe(res.createdClasses[0].id)
    expect(db.studentOf('a2').groupId).toBe('g1a')
  })

  it('пишет в журнал: кто, что переименовано, кто выпущен, кто остался — без имён и паролей', async () => {
    const { db, service } = setup()
    await service.apply(admin, await input(service, { repeatStudentIds: ['c1'] }))
    expect(db.audit).toHaveLength(1)
    const a = db.audit[0]
    expect(a).toMatchObject({ actorId: 'admin', entity: 'SchoolYearTransition', entityId: 'k1' })
    expect(a.diff.renamed).toEqual(expect.arrayContaining([{ id: 'g1a', from: '1А', to: '2А' }]))
    expect(a.diff.graduated.find((g: any) => g.groupId === 'g11a').studentIds.sort()).toEqual(['d1', 'd2'])
    expect(a.diff.repeated).toEqual([{ studentId: 'c1', fromGroupId: 'g5b', toGroupId: 'g4b' }])
    expect(JSON.stringify(a.diff)).not.toMatch(/Ф\w+|Али/)
  })

  it('сбрасывает кэш сводок школы', async () => {
    const { service, redis } = setup()
    await service.apply(admin, await input(service))
    expect(redis.delByPattern).toHaveBeenCalledWith('analytics:dashboard:k1:*')
    expect(redis.delByPattern).toHaveBeenCalledWith('finance:group:g1a:*')
  })

  it('если что-то упало посередине — не меняется ничего (и в журнале пусто)', async () => {
    const { db, service } = setup()
    const before = JSON.stringify([db.groups, db.students])
    db.failOnUpdateOf = '5Б' // переименование падает на одном из классов
    await expect(service.apply(admin, await input(service))).rejects.toThrow('boom')
    expect(JSON.stringify([db.groups, db.students])).toBe(before)
    expect(db.audit).toHaveLength(0)
  })

  describe('защита от ошибок', () => {
    it('просмотр устарел (добавили ученика) — 409 STALE_PREVIEW, ничего не меняется', async () => {
      const { db, service } = setup()
      const inp = await input(service)
      db.addStudent('late', 'g1a')
      const err: any = await service.apply(admin, inp).catch((e) => e)
      expect(err).toBeInstanceOf(ConflictException)
      expect(err.getResponse()).toMatchObject({ code: 'STALE_PREVIEW' })
      expect(db.groupOf('g1a').name).toBe('1А')
      expect(db.audit).toHaveLength(0)
    })

    it('повторное нажатие с тем же просмотром не сдвигает классы второй раз', async () => {
      const { db, service } = setup()
      const inp = await input(service)
      await service.apply(admin, inp)
      const err: any = await service.apply(admin, { ...inp, acknowledgeRepeat: true }).catch((e) => e)
      expect(err).toBeInstanceOf(ConflictException)
      expect(err.getResponse()).toMatchObject({ code: 'STALE_PREVIEW' })
      expect(db.groupOf('g1a').name).toBe('2А') // не 3А
    })

    it('перевод уже делали недавно — нужно отдельное подтверждение (ALREADY_DONE)', async () => {
      const { db, service } = setup()
      await service.apply(admin, await input(service))
      const p = await service.preview(admin, {})
      expect(p.alreadyDoneAt).not.toBeNull()
      const inp: TransitionInput = { lastGrade: 11, createFirstGrade: false, repeatStudentIds: [], fingerprint: p.fingerprint }
      const err: any = await service.apply(admin, inp).catch((e) => e)
      expect(err.getResponse()).toMatchObject({ code: 'ALREADY_DONE' })
      expect(db.groupOf('g1a').name).toBe('2А')
      // с подтверждением — можно (например, школа с двумя сменами или ошибка в прошлый раз)
      await service.apply(admin, { ...inp, acknowledgeRepeat: true })
      expect(db.groupOf('g1a').name).toBe('3А')
    })

    it(`перевод старше ${ALREADY_DONE_DAYS} дней повторным не считается`, async () => {
      const { db, service } = setup()
      db.audit.push({
        actorId: 'x', action: 'UPDATE', entity: 'SchoolYearTransition', entityId: 'k1', diff: {},
        createdAt: new Date(Date.now() - (ALREADY_DONE_DAYS + 5) * 86_400_000),
      })
      expect((await service.preview(admin, {})).alreadyDoneAt).toBeNull()
      await expect(service.apply(admin, await input(service))).resolves.toBeDefined()
    })

    it('второгодник не из этой школы или несуществующий — 400, ничего не меняется', async () => {
      const { db, service } = setup()
      await expect(service.apply(admin, await input(service, { repeatStudentIds: ['z1'] }))).rejects.toBeInstanceOf(BadRequestException)
      await expect(service.apply(admin, await input(service, { repeatStudentIds: ['nobody'] }))).rejects.toBeInstanceOf(BadRequestException)
      expect(db.groupOf('g1a').name).toBe('1А')
      expect(db.audit).toHaveLength(0)
    })

    it('ученик «Кружка» не может остаться на второй год', async () => {
      const { service } = setup()
      await expect(service.apply(admin, await input(service, { repeatStudentIds: ['k1s'] }))).rejects.toBeInstanceOf(BadRequestException)
    })

    it.each([0, 12, 2.5])('последний класс %s — 400', async (n) => {
      const { service } = setup()
      await expect(service.apply(admin, { ...(await input(service)), lastGrade: n })).rejects.toBeInstanceOf(BadRequestException)
    })
  })

  describe('права', () => {
    it.each(['TEACHER', 'PARENT', 'STUDENT', 'VIEWER'] as const)('%s — 403', async (role) => {
      const { db, service } = setup()
      const inp = await input(service)
      const user = { ...admin, role } as AuthUser
      await expect(service.apply(user, inp)).rejects.toBeInstanceOf(ForbiddenException)
      await expect(service.preview(user, {})).rejects.toBeInstanceOf(ForbiddenException)
      expect(db.groupOf('g1a').name).toBe('1А')
    })

    it('глобальный администратор без школы — 403: у него нет «своих» классов', async () => {
      const { service } = setup()
      const root = { ...admin, role: 'SUPER_ADMIN', kindergartenId: null } as AuthUser
      await expect(service.preview(root, {})).rejects.toBeInstanceOf(ForbiddenException)
    })

    it('администратор другой школы видит и меняет только свою', async () => {
      const { db, service } = setup()
      const k2: AuthUser = { ...admin, sub: 'admin2', kindergartenId: 'k2' }
      const p = await service.preview(k2, {})
      expect(p.classes.map((c) => c.id).sort()).toEqual(['x11a', 'x1a'])
      await service.apply(k2, { lastGrade: 11, createFirstGrade: false, repeatStudentIds: [], fingerprint: p.fingerprint })
      expect(db.groupOf('x1a').name).toBe('2А')
      expect(db.groupOf('g1a').name).toBe('1А')
      expect(db.groupOf('g11a').isActive).toBe(true)
    })
  })
})

describe('SchoolYearService — ручные правки (changes)', () => {
  it('просмотр с правками показывает новые названия и пересчитывает итог, ничего не меняя', async () => {
    const { db, service } = setup()
    const before = JSON.stringify([db.groups, db.students, db.audit])
    const p = await service.preview(admin, { changes: [{ groupId: 'g4b', action: 'PROMOTE', newName: '5В' }, { groupId: 'g5b', action: 'GRADUATE' }] })
    expect(JSON.stringify([db.groups, db.students, db.audit])).toBe(before)
    const by = Object.fromEntries(p.classes.map((c) => [c.id, c]))
    expect(by.g4b.newName).toBe('5В')
    expect(by.g5b.action).toBe('GRADUATE')
    expect(p.totals.graduatedClasses).toBe(3)
  })

  it('перевод применяет своё название, выпуск и «не меняется»; чужая школа не затронута', async () => {
    const { db, service } = setup()
    const changes = [
      { groupId: 'g1a', action: 'PROMOTE' as const, newName: '2Г' },
      { groupId: 'g4b', action: 'KEEP' as const },
      { groupId: 'g5b', action: 'GRADUATE' as const },
    ]
    const p = await service.preview(admin, { changes })
    const result = await service.apply(admin, { lastGrade: 11, createFirstGrade: true, repeatStudentIds: [], changes, fingerprint: p.fingerprint })
    expect(db.groupOf('g1a').name).toBe('2Г')
    expect(db.groupOf('g4b').name).toBe('4Б')
    expect(db.groupOf('g4b').isActive).toBe(true)
    expect(db.groupOf('g5b').isActive).toBe(false)
    expect(db.groupOf('g5b').name).toContain('5Б (выпуск')
    expect(db.students.filter((s) => s.groupId === 'g5b').every((s) => s.status === 'ARCHIVED')).toBe(true)
    expect(db.students.filter((s) => s.groupId === 'g4b').every((s) => s.status === 'ACTIVE')).toBe(true)
    expect(result.graduatedClasses).toBe(3)
    expect(db.groupOf('x1a').name).toBe('1А')
    const diff = db.audit[0].diff
    expect(diff.renamed.map((r: any) => r.to)).toEqual(['2Г'])
  })

  it('своё название ставит цифру и метку класса из нового названия', async () => {
    const { db, service } = setup()
    db.groupOf('g4b').gradeNumber = 4
    db.groupOf('g4b').gradeLabel = '4Б'
    db.groupOf('g1a').gradeNumber = 1
    db.groupOf('g1a').gradeLabel = '1А'
    const changes = [{ groupId: 'g4b', action: 'PROMOTE' as const, newName: '7Б' }]
    const p = await service.preview(admin, { changes })
    await service.apply(admin, { lastGrade: 11, createFirstGrade: true, repeatStudentIds: [], changes, fingerprint: p.fingerprint })
    expect(db.groupOf('g4b')).toMatchObject({ name: '7Б', gradeNumber: 7, gradeLabel: '7Б' })
    // обычное «следующий по порядку» работает как раньше
    expect(db.groupOf('g1a')).toMatchObject({ name: '2А', gradeNumber: 2, gradeLabel: '2А' })
  })

  it('дубль названия — 400, ничего не меняется', async () => {
    const { db, service } = setup()
    const before = JSON.stringify([db.groups, db.students, db.audit])
    const changes = [{ groupId: 'g4b', action: 'PROMOTE' as const, newName: '2А' }]
    await expect(service.preview(admin, { changes })).rejects.toBeInstanceOf(BadRequestException)
    const inp = await input(service)
    await expect(service.apply(admin, { ...inp, changes })).rejects.toBeInstanceOf(BadRequestException)
    expect(JSON.stringify([db.groups, db.students, db.audit])).toBe(before)
  })

  it('класс чужой школы в правках — 400, и в школе ничего не меняется', async () => {
    const { db, service } = setup()
    const before = JSON.stringify([db.groups, db.students, db.audit])
    const inp = await input(service)
    await expect(service.apply(admin, { ...inp, changes: [{ groupId: 'x1a', action: 'GRADUATE' }] })).rejects.toBeInstanceOf(BadRequestException)
    expect(JSON.stringify([db.groups, db.students, db.audit])).toBe(before)
  })

  it('просмотр возвращает, куда пойдут оставленные на второй год', async () => {
    const { service } = setup()
    const p = await service.preview(admin, { repeatStudentIds: ['c1'] })
    expect(p.repeaters).toEqual([{ studentId: 'c1', fromGroupId: 'g5b', toGroupId: 'g4b', toName: '5Б' }])
  })
})

describe('SchoolYearService — перевод только в сезон (15 августа – 30 сентября)', () => {
  const saved = process.env.SCHOOL_YEAR_TRANSITION_ANYTIME
  const atDate = (iso: string) =>
    jest.useFakeTimers({
      now: new Date(iso),
      // подменяем только дату: промисы и таймеры остаются настоящими
      doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    })
  beforeEach(() => { delete process.env.SCHOOL_YEAR_TRANSITION_ANYTIME })
  afterEach(() => {
    jest.useRealTimers()
    process.env.SCHOOL_YEAR_TRANSITION_ANYTIME = saved
  })

  it('в декабре просмотр работает, но перевод закрыт: applyOpen=false', async () => {
    atDate('2026-12-12T10:00:00Z')
    const { service } = setup()
    const p = await service.preview(admin, {})
    expect(p.applyOpen).toBe(false)
    expect(p.classes.length).toBeGreaterThan(0)
  })

  it('в декабре нажатие «Перевести» — 409 OUT_OF_SEASON, ничего не меняется и в журнале пусто', async () => {
    atDate('2026-12-12T10:00:00Z')
    const { db, redis, service } = setup()
    const inp = await input(service)
    const before = JSON.stringify([db.groups, db.students])
    const err: any = await service.apply(admin, inp).catch((e) => e)
    expect(err).toBeInstanceOf(ConflictException)
    expect(err.getResponse()).toMatchObject({ code: 'OUT_OF_SEASON' })
    expect(JSON.stringify([db.groups, db.students])).toBe(before)
    expect(db.audit).toHaveLength(0)
    expect(redis.delByPattern).not.toHaveBeenCalled()
  })

  it('«Перевести» закрыто и для того, кто знает правильный просмотр: тот же отказ даже с подтверждением повтора', async () => {
    atDate('2027-03-20T10:00:00Z')
    const { service } = setup()
    const inp = await input(service, { acknowledgeRepeat: true })
    await expect(service.apply(admin, inp)).rejects.toMatchObject({ response: { code: 'OUT_OF_SEASON' } })
  })

  it('в сентябре перевод проходит, просмотр показывает applyOpen=true', async () => {
    atDate('2027-09-02T07:00:00Z')
    const { db, service } = setup()
    expect((await service.preview(admin, {})).applyOpen).toBe(true)
    const result = await service.apply(admin, await input(service))
    expect(result.promotedClasses).toBe(3)
    expect(db.groupOf('g1a').name).toBe('2А')
  })

  it('права проверяются раньше сезона: учитель получает 403, а не «не сезон»', async () => {
    atDate('2026-12-12T10:00:00Z')
    const { service } = setup()
    const teacher = { ...admin, role: 'TEACHER' } as AuthUser
    await expect(service.apply(teacher, { lastGrade: 11, createFirstGrade: true, repeatStudentIds: [], fingerprint: 'x' })).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('переменная SCHOOL_YEAR_TRANSITION_ANYTIME=true открывает окно для проверок на своей машине', async () => {
    atDate('2026-12-12T10:00:00Z')
    process.env.SCHOOL_YEAR_TRANSITION_ANYTIME = 'true'
    const { service } = setup()
    expect((await service.preview(admin, {})).applyOpen).toBe(true)
    await expect(service.apply(admin, await input(service))).resolves.toMatchObject({ promotedClasses: 3 })
  })
})
