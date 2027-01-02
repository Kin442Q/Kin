import { BadRequestException } from '@nestjs/common'
import type { Prisma, Term } from '@prisma/client'

/**
 * Четыре четверти учебного года. В базе это обычные периоды (Term) с типом QUARTER; номер четверти
 * берём из названия («1 четверть», «II четверть»), а если его там нет — по датам.
 */

export type QuarterTerm = Pick<Term, 'id' | 'name' | 'type' | 'startDate' | 'endDate'>

export const QUARTER_NUMBERS = [1, 2, 3, 4] as const

const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4 }
const DAY_MS = 24 * 60 * 60 * 1000
/** Таджикистан живёт по UTC+5: сервер в UTC не должен сдвигать день. */
const SCHOOL_UTC_OFFSET_MS = 5 * 60 * 60 * 1000

/** Сегодняшний день школы как UTC-полночь (так хранятся @db.Date). */
export function schoolToday(now: Date = new Date()): Date {
  return new Date(new Date(now.getTime() + SCHOOL_UTC_OFFSET_MS).toISOString().slice(0, 10))
}

/** Учебный год по дате: 2026 — это 2026/27 (с августа). */
export function schoolYearOf(date: Date): number {
  return date.getUTCMonth() >= 7 ? date.getUTCFullYear() : date.getUTCFullYear() - 1
}

export function quarterNumber(term: QuarterTerm): number | null {
  if (term.type !== 'QUARTER') return null
  const digit = /(?:^|\D)([1-4])(?!\d)/.exec(term.name)
  if (digit) return Number(digit[1])
  const roman = /(?:^|\s)(IV|III|II|I)(?=\s|$|[-.])/i.exec(term.name)
  if (roman) return ROMAN[roman[1].toUpperCase()]
  const middle = new Date((term.startDate.getTime() + term.endDate.getTime()) / 2).getUTCMonth() + 1
  if (middle >= 8 && middle <= 10) return 1
  if (middle >= 11 || middle === 1) return 2
  return middle <= 3 ? 3 : 4
}

/** Четверти учебного года по порядку; null — такой четверти в школе ещё нет. */
export function pickQuarters<T extends QuarterTerm>(terms: readonly T[], schoolYear: number): (T | null)[] {
  const sorted = terms
    .filter((t) => schoolYearOf(t.startDate) === schoolYear)
    .sort((a, b) => a.startDate.getTime() - b.startDate.getTime())
  return QUARTER_NUMBERS.map((n) => sorted.find((t) => quarterNumber(t) === n) ?? null)
}

/** Примерные даты четверти: точные директор правит в «Учебных периодах». */
export function defaultQuarterDates(n: number, schoolYear: number): { startDate: Date; endDate: Date } {
  const next = schoolYear + 1
  const [from, to] = [
    [`${schoolYear}-09-01`, `${schoolYear}-11-03`],
    [`${schoolYear}-11-10`, `${schoolYear}-12-31`],
    [`${next}-01-10`, `${next}-03-20`],
    [`${next}-04-01`, `${next}-05-31`],
  ][n - 1]
  return { startDate: new Date(from), endDate: new Date(to) }
}

/** Даты новой четверти, чтобы она не налезла на соседние, которые в школе уже есть. */
export function fitQuarterDates(n: number, schoolYear: number, quarters: readonly (QuarterTerm | null)[]) {
  let { startDate, endDate } = defaultQuarterDates(n, schoolYear)
  quarters.forEach((q, i) => {
    if (!q) return
    if (i + 1 < n && q.endDate >= startDate) startDate = new Date(q.endDate.getTime() + DAY_MS)
    if (i + 1 > n && q.startDate <= endDate) endDate = new Date(q.startDate.getTime() - DAY_MS)
  })
  return endDate >= startDate ? { startDate, endDate } : null
}

/**
 * Создаёт недостающие четверти из `numbers` и возвращает все четыре (уже существующие не трогает).
 * Вызывать внутри транзакции: замок не даёт двум людям одновременно создать одну четверть дважды.
 */
export async function ensureQuarters(
  tx: Prisma.TransactionClient,
  kindergartenId: string,
  schoolYear: number,
  numbers: readonly number[] = QUARTER_NUMBERS,
): Promise<(Term | null)[]> {
  const key = `quarters:${kindergartenId}`
  await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${key}))) AS l`
  const quarters = pickQuarters(await tx.term.findMany({ where: { kindergartenId, type: 'QUARTER' } }), schoolYear)
  for (const n of QUARTER_NUMBERS) {
    if (quarters[n - 1] || !numbers.includes(n)) continue
    const dates = fitQuarterDates(n, schoolYear, quarters)
    if (!dates) {
      throw new BadRequestException(
        `Не получилось добавить ${n} четверть: её даты заняты соседней четвертью. Исправьте даты в «Учебных периодах».`,
      )
    }
    quarters[n - 1] = await tx.term.create({
      data: { name: `${n} четверть`, type: 'QUARTER', ...dates, kindergartenId },
    })
  }
  return quarters
}
