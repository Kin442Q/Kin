import { defaultQuarterDates, ensureQuarters, fitQuarterDates, pickQuarters, quarterNumber, schoolYearOf } from './quarters'

const d = (s: string) => new Date(s)
const term = (name: string, from: string, to: string, type = 'QUARTER') =>
  ({ id: name, name, type, startDate: d(from), endDate: d(to) }) as never as Parameters<typeof quarterNumber>[0]

describe('Четверти учебного года', () => {
  it.each([
    ['1 четверть', 1],
    ['Чоряки 2', 2],
    ['III четверть', 3],
    ['IV-четверть', 4],
    ['Четверть 2026/2027', 2], // номера в названии нет — по датам
  ])('номер: %s', (name, n) => {
    expect(quarterNumber(term(name, '2026-11-10', '2026-12-31'))).toBe(n)
  })

  it('номер по датам, если в названии его нет; полугодие — не четверть', () => {
    for (const n of [1, 2, 3, 4]) {
      const { startDate, endDate } = defaultQuarterDates(n, 2026)
      expect(quarterNumber({ id: 'x', name: 'Четверть', type: 'QUARTER', startDate, endDate })).toBe(n)
    }
    expect(quarterNumber(term('1 полугодие', '2026-09-01', '2026-12-31', 'SEMESTER'))).toBeNull()
  })

  it('берёт четверти только своего учебного года', () => {
    const old = term('1 четверть', '2025-09-01', '2025-11-03')
    const q2 = term('2 четверть', '2026-11-10', '2026-12-31')
    const q3 = term('3 четверть', '2027-01-10', '2027-03-20')
    expect(pickQuarters([old, q3, q2], 2026)).toEqual([null, q2, q3, null])
    expect(schoolYearOf(d('2027-01-02'))).toBe(2026)
  })

  it('новая четверть не налезает на соседнюю', () => {
    const q2 = term('2 четверть', '2026-10-28', '2026-12-31')
    expect(fitQuarterDates(1, 2026, [null, q2, null, null])).toEqual({ startDate: d('2026-09-01'), endDate: d('2026-10-27') })
    const whole = term('2 четверть', '2026-09-01', '2026-12-31')
    expect(fitQuarterDates(1, 2026, [null, whole, null, null])).toBeNull()
  })

  it('создаёт только недостающие', async () => {
    const tx = {
      $queryRaw: jest.fn(),
      term: {
        findMany: jest.fn().mockResolvedValue([term('2 четверть', '2026-11-10', '2026-12-31')]),
        create: jest.fn(async (a: { data: object }) => a.data),
      },
    }
    const res = await ensureQuarters(tx as never, 'kA', 2026)
    expect(tx.term.create.mock.calls.map((c) => (c[0].data as { name: string }).name)).toEqual(['1 четверть', '3 четверть', '4 четверть'])
    expect(res.every(Boolean)).toBe(true)
  })
})
