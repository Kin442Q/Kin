import { SEASON_ENV, isTransitionOpen } from './school-year.season'

describe('isTransitionOpen — окно перевода: 15 августа – 30 сентября (время школы UTC+5)', () => {
  const at = (iso: string, env: NodeJS.ProcessEnv = {}) => isTransitionOpen(new Date(iso), env)

  it.each([
    ['2026-08-14T12:00:00Z', false],
    ['2026-08-15T12:00:00Z', true],
    ['2026-09-01T00:00:00Z', true],
    ['2026-09-30T12:00:00Z', true],
    ['2026-10-01T12:00:00Z', false],
    ['2026-12-12T12:00:00Z', false],
    ['2027-01-15T12:00:00Z', false],
    ['2027-06-15T12:00:00Z', false],
  ])('%s → %s', (iso, open) => {
    expect(at(iso)).toBe(open)
  })

  it('границы считаются по времени школы, а не сервера: в 20:00 UTC уже следующий день', () => {
    expect(at('2026-08-14T20:00:00Z')).toBe(true) // 01:00 15 августа в Душанбе
    expect(at('2026-09-30T20:00:00Z')).toBe(false) // 01:00 1 октября в Душанбе
    expect(at('2026-08-14T18:59:00Z')).toBe(false) // 23:59 14 августа
  })

  it('переменная окружения открывает окно только значением true', () => {
    expect(at('2026-12-12T12:00:00Z', { [SEASON_ENV]: 'true' })).toBe(true)
    expect(at('2026-12-12T12:00:00Z', { [SEASON_ENV]: 'false' })).toBe(false)
    expect(at('2026-12-12T12:00:00Z', { [SEASON_ENV]: '1' })).toBe(false)
    expect(at('2026-12-12T12:00:00Z', { [SEASON_ENV]: '' })).toBe(false)
  })
})
