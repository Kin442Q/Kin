/**
 * Итоги месяца для родителя: считает система по оценкам, без догадок и советов.
 * Копия для приложения — mobile/src/lib/monthSummary.ts (совпадение проверяет тест).
 */

/** Меньше оценок по предмету за месяц — вывод не делаем: одна двойка ещё ничего не говорит. */
export const MIN_GRADES = 3

interface Grade {
  date: string
  value: number
  subjectId: string
  subject?: { name: string } | null
}

export interface SubjectMonth {
  subjectId: string
  name: string
  count: number
  /** Средний балл, округлён до десятых: сравниваем то, что видно на экране */
  average: number
}

export interface MonthSummary {
  /** Всего оценок за месяц, вместе с предметами, где их мало */
  count: number
  /** Предметы с лучшим баллом (при равенстве — все) */
  highest: SubjectMonth[]
  /** Предметы с худшим баллом; пусто, если сравнивать не с чем или баллы одинаковые */
  lowest: SubjectMonth[]
}

/** Месяцы «YYYY-MM», где есть оценки, от старых к новым. Дата приходит как UTC-полночь: берём календарную часть. */
export function gradeMonths(grades: Grade[]): string[] {
  return [...new Set(grades.map((g) => g.date.slice(0, 7)))].sort()
}

export function monthSummary(grades: Grade[], month: string): MonthSummary {
  const inMonth = grades.filter((g) => g.date.startsWith(month))
  const bySubject = new Map<string, { name: string; values: number[] }>()
  for (const g of inMonth) {
    const row = bySubject.get(g.subjectId) ?? { name: g.subject?.name ?? '—', values: [] }
    row.values.push(g.value)
    bySubject.set(g.subjectId, row)
  }
  const subjects: SubjectMonth[] = [...bySubject]
    .filter(([, s]) => s.values.length >= MIN_GRADES)
    .map(([subjectId, s]) => ({
      subjectId,
      name: s.name,
      count: s.values.length,
      average: Math.round((s.values.reduce((a, b) => a + b, 0) / s.values.length) * 10) / 10,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const averages = subjects.map((s) => s.average)
  const max = Math.max(...averages)
  const min = Math.min(...averages)
  return {
    count: inMonth.length,
    highest: subjects.filter((s) => s.average === max),
    lowest: min < max ? subjects.filter((s) => s.average === min) : [],
  }
}
