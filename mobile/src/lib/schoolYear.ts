import dayjs, { type Dayjs } from 'dayjs'

/** Первое сентября текущего учебного года (YYYY-MM-DD): с этой даты показываем пропуски. */
export function schoolYearStart(today: Dayjs = dayjs()): string {
  // month() считается с нуля: 8 — сентябрь.
  const year = today.month() >= 8 ? today.year() : today.year() - 1
  return `${year}-09-01`
}
