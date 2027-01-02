import { http } from './http'

/* ============================================================
   Итоги четвертей (/v1/term-grades и ручки родителя/ученика).
   Итог — оценка учителя (TEACHER), а без неё расчётная по
   среднему баллу (SYSTEM). Расчёт делает только сервер.
   ============================================================ */

export type TermGradeSource = 'TEACHER' | 'SYSTEM'

export interface CalculatedTermGrade {
  /** null — посчитать нельзя (см. reason). */
  value: number | null
  average: number | null
  count: number
  asOf: string | null
  reason: 'NO_GRADES' | 'OUT_OF_SCALE' | null
}

export interface TermGradeItem {
  studentId: string
  /** Действующий итог; null — нет ни оценки учителя, ни расчёта. */
  value: number | null
  source: TermGradeSource | null
  /** TEACHER — когда поставлен; SYSTEM — по какую дату есть оценки. */
  date: string | null
  manual: { value: number; setAt: string; setBy: { id: string; fullName: string } | null } | null
  calculated: CalculatedTermGrade
}

export interface ClassTermGrades {
  /** Максимальная оценка по шкале школы: 5 или 10. */
  scaleMax: number
  items: TermGradeItem[]
}

export interface TermGradeKey {
  termId: string
  subjectId: string
  studentId: string
}

/** Итоги одного ученика — для него самого и родителя. */
export interface StudentTermReport {
  scaleMax: number
  terms: Array<{
    id: string
    name: string
    /** HALF / YEAR — полугодовая и годовая, посчитанные из четвертей; иначе тип периода школы. */
    type?: string
    /** Для HALF: 1 или 2. */
    number?: number
    startDate: string
    endDate: string
    finished: boolean
    subjects: Array<{
      subject: { id: string; name: string; color: string }
      value: number
      source: TermGradeSource
      date: string
      average: number | null
      count: number
      /** Полугодие и год: итоги четвертей, из которых получена оценка. */
      parts?: number[]
    }>
  }>
}

export interface PeriodGrade {
  value: number
  average: number
  parts: number[]
}

/** Итоговые класса за учебный год: четыре четверти, полугодовые и годовая. */
export interface YearGrades {
  scaleMax: number
  /** 2026 — это 2026/27. */
  schoolYear: number
  quarters: Array<{
    number: number
    /** null — четверти в школе ещё нет: появится при первой сохранённой оценке. */
    term: { id: string; name: string; startDate: string; endDate: string } | null
    started: boolean
    finished: boolean
  }>
  items: Array<{
    studentId: string
    quarters: (TermGradeItem | null)[]
    half1: PeriodGrade | null
    half2: PeriodGrade | null
    year: PeriodGrade | null
  }>
}

export const termGradesApi = {
  year: (params: { groupId: string; subjectId: string }) =>
    http.get<YearGrades>('/v1/term-grades/year', { params }).then((r) => r.data),
  setYear: (dto: {
    groupId: string
    subjectId: string
    marks: { studentId: string; quarter: number; value: number | null }[]
  }) => http.put<YearGrades>('/v1/term-grades/year', dto).then((r) => r.data),
  list: (params: { termId: string; subjectId: string; groupId: string }) =>
    http.get<ClassTermGrades>('/v1/term-grades', { params }).then((r) => r.data),
  set: (dto: TermGradeKey & { value: number }) =>
    http.put<{ scaleMax: number; item: TermGradeItem }>('/v1/term-grades', dto).then((r) => r.data),
  /** Убрать оценку учителя: снова действует расчётная. */
  reset: (params: TermGradeKey) =>
    http
      .delete<{ scaleMax: number; item: TermGradeItem }>('/v1/term-grades', { params })
      .then((r) => r.data),
}
