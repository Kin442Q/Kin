/**
 * Когда можно выполнять перевод школы на новый учебный год.
 *
 * Владелец сказал: переход будет только в сентябре. Среди учебного года (декабрь, март…)
 * одно случайное нажатие сдвинет все классы школы, поэтому «Перевести» работает только в этом окне:
 * с 15 августа (классы готовят до 1 сентября) по 30 сентября. Просмотр доступен всегда.
 *
 * Если окно изменится — поменяйте и текст в SchoolYearTransitionModal / ui.json
 * («Перевод доступен с 15 августа по 30 сентября…»).
 *
 * Для проверок на своей машине окно можно открыть переменной окружения
 * SCHOOL_YEAR_TRANSITION_ANYTIME=true (на рабочем сервере её не ставят).
 */
export const SEASON_ENV = 'SCHOOL_YEAR_TRANSITION_ANYTIME'
export const SEASON_FROM = { month: 8, day: 15 }
export const SEASON_TO = { month: 9, day: 30 }

/** Таджикистан живёт по UTC+5: сервер в UTC не должен сдвигать границы окна на день. */
const SCHOOL_UTC_OFFSET_HOURS = 5

export function isTransitionOpen(now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[SEASON_ENV] === 'true') return true
  const local = new Date(now.getTime() + SCHOOL_UTC_OFFSET_HOURS * 60 * 60 * 1000)
  const monthDay = (local.getUTCMonth() + 1) * 100 + local.getUTCDate()
  return monthDay >= SEASON_FROM.month * 100 + SEASON_FROM.day && monthDay <= SEASON_TO.month * 100 + SEASON_TO.day
}
