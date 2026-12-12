import { createHash } from 'crypto'

/**
 * Перевод школы на новый учебный год — чистая логика без базы: из классов и учеников строится план
 * («1А → 2А», «11 класс выпускается», «остаётся на второй год»), а сервис его применяет.
 *
 * Как устроен перевод. Класс — это «когорта»: учитель, расписание, чат с родителями, предметы и
 * вся история привязаны к нему. Поэтому класс не пересоздаётся, а переименовывается: «1А» → «2А»,
 * ученики остаются в нём, их оценки и посещаемость (они хранятся по датам) не меняются.
 * Класс последней параллели (по умолчанию 11) выпускается: ученики получают статус «Выпустился»
 * (ARCHIVED), сам класс скрывается (isActive = false) и не мешает в списках.
 * Для новых первоклассников создаются пустые классы с прежними названиями («1А», «1Б»).
 * Ученик, оставленный на второй год, переходит в класс, который после переименования носит
 * название его прежнего класса («5Б» → в тот, что стал «5Б» из бывшего «4Б»).
 */

export const MIN_GRADE = 1
export const MAX_GRADE = 11
/** Последняя параллель по умолчанию: в школах Таджикистана 11 классов. */
export const DEFAULT_LAST_GRADE = 11

export type ClassAction = 'PROMOTE' | 'GRADUATE' | 'KEEP'

/** Самое длинное название класса, которое принимаем при ручной правке. */
export const MAX_CLASS_NAME = 50

/** Ручная правка директора для одного класса поверх предложения системы. */
export interface ClassChange {
  groupId: string
  action: ClassAction
  /** Новое название при action = PROMOTE; пусто — берём следующий по порядку («1А» → «2А»). */
  newName?: string | null
}

export interface PlanStudent {
  id: string
  firstName: string
  lastName: string
  middleName: string | null
  status: 'ACTIVE' | 'ON_HOLD' | 'ARCHIVED'
}

export interface PlanGroup {
  id: string
  name: string
  gradeNumber: number | null
  gradeLabel: string | null
  students: PlanStudent[]
}

export interface PlanOptions {
  /** Последняя параллель школы: её класс выпускается. */
  lastGrade: number
  /** Создать пустые классы для новых первоклассников. */
  createFirstGrade: boolean
  /** Ученики, которые остаются в той же параллели (повторное обучение). */
  repeatStudentIds: string[]
  /** Ручные правки по классам: другое название, «выпуск» или «не меняется». */
  changes?: ClassChange[]
}

export interface ClassPlan {
  id: string
  name: string
  grade: number | null
  action: ClassAction
  /** Новое название при переводе; для выпуска и «без изменений» — null. */
  newName: string | null
  students: Array<{ id: string; name: string; status: PlanStudent['status'] }>
}

export interface NewClassPlan {
  name: string
  /** С какого класса копируем цвет, вместимость и плату. */
  basedOnGroupId: string
  reason: 'FIRST_GRADE' | 'REPEAT'
}

export interface RepeaterPlan {
  studentId: string
  fromGroupId: string
  /** Существующий класс, который станет «прежним» (после переименования), или null, если его создаём. */
  toGroupId: string | null
  toName: string
}

export interface Plan {
  classes: ClassPlan[]
  newClasses: NewClassPlan[]
  repeaters: RepeaterPlan[]
  graduatingGroupIds: string[]
}

export class PlanError extends Error {}

/** «1А» → { grade: 1, rest: 'А' }, «5 Б» → { grade: 5, rest: ' Б' }; «Кружок» и «2025» → null. */
export function parseGradeName(name: string): { grade: number; rest: string } | null {
  const m = (name ?? '').trim().match(/^(\d{1,2})(?!\d)(.*)$/)
  if (!m) return null
  return { grade: Number(m[1]), rest: m[2] }
}

export function fullName(s: Pick<PlanStudent, 'lastName' | 'firstName' | 'middleName'>): string {
  return [s.lastName, s.firstName, s.middleName].filter(Boolean).join(' ')
}

/** Название класса на следующий год: цифра параллели растёт, остальное (буква, пробел) сохраняется. */
export function nextClassName(name: string): string | null {
  const p = parseGradeName(name)
  if (!p) return null
  return `${p.grade + 1}${p.rest}`
}

/** Тот же «хвост» (букву), но с другой цифрой: у классов с числом в gradeLabel («5А»). */
export function shiftGradeLabel(label: string | null): string | null {
  return label ? nextClassName(label) : null
}

function isEnrolled(s: PlanStudent): boolean {
  return s.status !== 'ARCHIVED'
}

/**
 * Отпечаток текущего состава классов. Просмотр запоминает его, перевод сверяет: если за это время
 * кто-то добавил ученика, переименовал или перевёл класс, применять устаревший просмотр нельзя.
 */
export function fingerprintOf(groups: PlanGroup[]): string {
  const norm = groups
    .map((g) => ({
      id: g.id,
      name: g.name,
      students: g.students
        .filter(isEnrolled)
        .map((s) => `${s.id}:${s.status}`)
        .sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id))
  return createHash('sha1').update(JSON.stringify(norm)).digest('hex')
}

export function buildPlan(groups: PlanGroup[], options: PlanOptions): Plan {
  const { lastGrade, createFirstGrade } = options

  const changeById = new Map<string, ClassChange>()
  for (const ch of options.changes ?? []) {
    if (!groups.some((g) => g.id === ch.groupId)) throw new PlanError('Класс из списка изменений не найден в школе')
    changeById.set(ch.groupId, ch)
  }

  const classes: ClassPlan[] = groups.map((g) => {
    const parsed = parseGradeName(g.name)
    const grade = parsed ? parsed.grade : null
    let action: ClassAction = 'KEEP'
    let newName: string | null = null
    if (grade !== null && grade >= MIN_GRADE && grade < lastGrade) {
      action = 'PROMOTE'
      newName = nextClassName(g.name)
    } else if (grade !== null && grade === lastGrade) {
      action = 'GRADUATE'
    }
    const change = changeById.get(g.id)
    if (change) {
      action = change.action
      if (action === 'PROMOTE') {
        newName = (change.newName ?? '').trim() || nextClassName(g.name)
        if (!newName) throw new PlanError('Название класса не может быть пустым')
        if (newName.length > MAX_CLASS_NAME) throw new PlanError('Название класса слишком длинное')
      } else {
        newName = null
      }
    }
    return {
      id: g.id,
      name: g.name,
      grade,
      action,
      newName,
      students: g.students
        .filter(isEnrolled)
        .map((s) => ({ id: s.id, name: fullName(s), status: s.status })),
    }
  })

  // Новые классы создаём по одному на название, даже если их просят и «первоклассники», и «второгодники».
  const newClasses: NewClassPlan[] = []
  const newByName = new Map<string, NewClassPlan>()
  const addNew = (name: string, basedOnGroupId: string, reason: NewClassPlan['reason']) => {
    const key = name.trim().toLowerCase()
    const known = newByName.get(key)
    if (known) return known
    const item: NewClassPlan = { name, basedOnGroupId, reason }
    newByName.set(key, item)
    newClasses.push(item)
    return item
  }

  // Классы, которые остаются в школе под этим названием после перевода: переименованные и «не меняется».
  const survivorByName = new Map<string, ClassPlan>()
  for (const c of classes) {
    const name = c.action === 'PROMOTE' ? c.newName : c.action === 'KEEP' ? c.name : null
    if (!name) continue
    const key = name.trim().toLowerCase()
    // при совпадении «переименованный» важнее: в него переходят второгодники
    if (!survivorByName.has(key) || c.action === 'PROMOTE') survivorByName.set(key, c)
  }

  if (createFirstGrade) {
    for (const c of classes) {
      if (c.action !== 'PROMOTE' || c.grade !== MIN_GRADE) continue
      // Название «1А» освободилось только если директор не оставил его за кем-то ещё.
      if (survivorByName.has(c.name.trim().toLowerCase())) continue
      addNew(c.name, c.id, 'FIRST_GRADE')
    }
  }

  const promotedByNewName = survivorByName

  const byStudent = new Map<string, ClassPlan>()
  for (const c of classes) for (const s of c.students) byStudent.set(s.id, c)

  const repeaters: RepeaterPlan[] = []
  const seen = new Set<string>()
  for (const id of options.repeatStudentIds) {
    if (seen.has(id)) continue
    seen.add(id)
    const from = byStudent.get(id)
    if (!from) throw new PlanError('Ученик не найден среди учеников классов школы')
    if (from.action === 'KEEP') {
      throw new PlanError(`Класс «${from.name}» не меняется при переводе — оставлять в нём ученика на второй год не нужно`)
    }
    const key = from.name.trim().toLowerCase()
    const target = promotedByNewName.get(key)
    if (target) {
      repeaters.push({ studentId: id, fromGroupId: from.id, toGroupId: target.id, toName: from.name })
    } else {
      const created = addNew(from.name, from.id, 'REPEAT')
      repeaters.push({ studentId: id, fromGroupId: from.id, toGroupId: null, toName: created.name })
    }
  }

  assertNoNameClashes(classes, newClasses)

  return {
    classes,
    newClasses,
    repeaters,
    graduatingGroupIds: classes.filter((c) => c.action === 'GRADUATE').map((c) => c.id),
  }
}

/**
 * Два класса не должны получить одно название. Старые дубли среди «не меняется» не трогаем
 * (их директор не создавал при переводе) — смотрим только на группы, где есть переименованный или новый класс.
 */
function assertNoNameClashes(classes: ClassPlan[], newClasses: NewClassPlan[]): void {
  const groups = new Map<string, { renamedOrNew: boolean; count: number }>()
  const add = (name: string, renamedOrNew: boolean) => {
    const key = name.trim().toLowerCase()
    const g = groups.get(key) ?? { renamedOrNew: false, count: 0 }
    g.count += 1
    g.renamedOrNew = g.renamedOrNew || renamedOrNew
    groups.set(key, g)
  }
  for (const c of classes) {
    if (c.action === 'PROMOTE' && c.newName) add(c.newName, true)
    else if (c.action === 'KEEP') add(c.name, false)
  }
  for (const n of newClasses) add(n.name, true)
  for (const g of groups.values()) {
    if (g.count > 1 && g.renamedOrNew) {
      throw new PlanError('Два класса получат одинаковое название. Измените название одного из них')
    }
  }
}
