/**
 * Отметки ученика в журнале на телефоне: оценки и пропуски в одном ряду по датам.
 * За четверть их набираются десятки, поэтому в карточке видны только сегодняшние,
 * а все остальные открываются кнопкой и разложены по месяцам.
 */
export interface DayMark<G, S> {
  key: string
  /** YYYY-MM-DD */
  day: string
  grade?: G
  status?: S
}

export function dayMarks<G extends { id: string; date: string }, S extends string>(
  grades: G[],
  absences: Array<{ day: string; status: S }>,
): Array<DayMark<G, S>> {
  const marks: Array<DayMark<G, S>> = [
    ...grades.map((grade) => ({ key: grade.id, day: grade.date.slice(0, 10), grade })),
    ...absences.map(({ day, status }) => ({ key: `absent-${day}`, day, status })),
  ]
  return marks.sort((a, b) => a.day.localeCompare(b.day))
}

/**
 * По какой шкале красить оценки у родителя и ученика. Оценка выше 5 значит десятибалльную, даже если
 * в настройке школы пятибалльная (новые школы создаются пятибалльными); иначе верим настройке.
 * undefined — настройка неизвестна и все оценки не выше 5: тогда шкалу определяет сама оценка.
 */
export function gradeScaleMax(schoolMax: number | undefined, values: readonly number[]): number | undefined {
  return values.some((v) => v > 5) ? 10 : schoolMax
}

/** Отметки, уже отсортированные по датам, группами по месяцам (YYYY-MM). */
export function byMonth<M extends { day: string }>(marks: M[]): Array<{ month: string; marks: M[] }> {
  const months: Array<{ month: string; marks: M[] }> = []
  for (const mark of marks) {
    const month = mark.day.slice(0, 7)
    const last = months[months.length - 1]
    if (last && last.month === month) last.marks.push(mark)
    else months.push({ month, marks: [mark] })
  }
  return months
}
