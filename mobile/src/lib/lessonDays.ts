/**
 * В какие дни учителю можно поставить оценку или «не был» из журнала: только в дни уроков.
 * Чистые функции (без React), даты — строки «YYYY-MM-DD».
 */

export type DayStatus = 'ok' | 'future' | 'no-lesson' | 'holiday'

export interface LessonDayRules {
  today: string
  /** Дни недели урока (1 = Пн … 7 = Вс); null — расписания этого предмета у класса нет */
  weekdays: ReadonlySet<number> | null
  /** Учебные периоды школы; пусто — каникулы неизвестны */
  terms: Array<{ startDate: string; endDate: string }>
  /** Даты, где у класса уже есть оценки по предмету: урок был, что бы ни говорило расписание */
  graded: ReadonlySet<string>
}

interface Lesson {
  dayOfWeek: number
  subject: { id: string } | null
}

/**
 * Дни недели, когда у класса урок по предмету. Учителя урока не смотрим: в расписании часто записан
 * другой учитель (замена, совместитель, вторая учётная запись), а урок в классе от этого не пропадает.
 * null — предмета в расписании нет.
 */
export function lessonWeekdays(lessons: Lesson[], subjectId: string): Set<number> | null {
  const days = lessons.filter((l) => l.subject?.id === subjectId).map((l) => l.dayOfWeek)
  return days.length ? new Set(days) : null
}

const toUtc = (day: string) => new Date(`${day}T00:00:00Z`)

export function addDays(day: string, n: number): string {
  const d = toUtc(day)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** 1 = понедельник … 7 = воскресенье, как в расписании. */
export const weekdayOf = (day: string): number => ((toUtc(day).getUTCDay() + 6) % 7) + 1

export function dayStatus(day: string, rules: LessonDayRules): DayStatus {
  if (day > rules.today) return 'future'
  if (rules.graded.has(day)) return 'ok'
  const weekday = weekdayOf(day)
  // Расписания нет — не знаем, в какие дни урок: закрываем только воскресенье
  if (rules.weekdays ? !rules.weekdays.has(weekday) : weekday === 7) return 'no-lesson'
  const inTerm = rules.terms.some((t) => day >= t.startDate.slice(0, 10) && day <= t.endDate.slice(0, 10))
  if (rules.terms.length && !inTerm) return 'holiday'
  return 'ok'
}

/** Ближайший доступный день, начиная с from: step -1 — назад, 1 — вперёд. null — за год не нашёлся. */
export function findLessonDay(from: string, step: -1 | 1, rules: LessonDayRules): string | null {
  let day = from
  for (let i = 0; i < 366; i++) {
    if (step === 1 && day > rules.today) return null
    if (dayStatus(day, rules) === 'ok') return day
    day = addDays(day, step)
  }
  return null
}

/** Клетки месяца «YYYY-MM» для сетки с понедельника: null — пустые клетки перед первым числом. */
export function monthCells(month: string): Array<string | null> {
  const first = `${month}-01`
  const cells: Array<string | null> = Array(weekdayOf(first) - 1).fill(null)
  for (let day = first; day.startsWith(month); day = addDays(day, 1)) cells.push(day)
  return cells
}

export function addMonths(month: string, n: number): string {
  const d = toUtc(`${month}-01`)
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 7)
}
