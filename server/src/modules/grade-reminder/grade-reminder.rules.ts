/**
 * Правила напоминаний учителям об оценках: когда отправлять и кому сегодня не нужно.
 * Чистые функции без базы.
 */

/** Часовой пояс школ: по нему считаются «сегодня», день недели и время отправки. */
export const REMINDER_TIME_ZONE = 'Asia/Dushanbe'

/** Утреннее напоминание. */
export const DEFAULT_REMINDER_TIME = '08:30'

/** Второе напоминание: через сколько минут после последнего урока учителя. */
export const DEFAULT_FOLLOWUP_DELAY_MINUTES = 15

/** Второе напоминание учителю, про уроки которого расписание ничего не говорит. */
export const DEFAULT_NO_SCHEDULE_TIME = '15:00'

/** Насколько позже своего времени утреннее напоминание ещё отправляется (сервер лежал, задание повторялось). */
export const LATE_LIMIT_MINUTES = 180

/** То же для второго напоминания. */
export const FOLLOWUP_LATE_LIMIT_MINUTES = 60

/** Проверка «кому пора второе напоминание»: раз в 5 минут с 07:00 до 21:55, кроме воскресенья. */
export const FOLLOWUP_CRON = '*/5 7-21 * * 1-6'

/** Задание из очереди может прийти на долю секунды раньше из-за расхождения часов. */
const EARLY_TOLERANCE_MINUTES = 5

export interface ReminderTime {
  hour: number
  minute: number
}

/**
 * «08:30» или «8:30»; «off» — выключено (time = null).
 * Пусто или опечатка — значение по умолчанию (invalid = true для опечатки): сервер из-за неё падать не должен.
 */
export function parseReminderTime(
  raw: string | undefined,
  fallback: string = DEFAULT_REMINDER_TIME,
): { time: ReminderTime | null; invalid: boolean } {
  const value = (raw ?? '').trim().toLowerCase()
  if (value === 'off') return { time: null, invalid: false }

  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value || fallback)
  if (match) return { time: { hour: Number(match[1]), minute: Number(match[2]) }, invalid: false }

  return { time: parseReminderTime(fallback, fallback).time, invalid: true }
}

/** Минуты после последнего урока: целое от 0 до 240 или «off». Пусто или опечатка — 15. */
export function parseDelayMinutes(raw: string | undefined): { minutes: number | null; invalid: boolean } {
  const value = (raw ?? '').trim().toLowerCase()
  if (value === 'off') return { minutes: null, invalid: false }
  if (!value) return { minutes: DEFAULT_FOLLOWUP_DELAY_MINUTES, invalid: false }
  if (/^\d{1,3}$/.test(value) && Number(value) <= 240) return { minutes: Number(value), invalid: false }
  return { minutes: DEFAULT_FOLLOWUP_DELAY_MINUTES, invalid: true }
}

export const toMinutes = (t: ReminderTime): number => t.hour * 60 + t.minute

export const formatReminderTime = (t: ReminderTime): string =>
  `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`

/** Расписание для очереди: каждый день, кроме воскресенья. */
export const reminderCron = (t: ReminderTime): string => `${t.minute} ${t.hour} * * 1-6`

export interface SchoolClock {
  /** Сегодня по Душанбе, YYYY-MM-DD */
  date: string
  /** 1 = понедельник … 7 = воскресенье, как в расписании уроков */
  weekday: number
  /** Минут от полуночи */
  minutes: number
}

export function schoolClock(now: Date): SchoolClock {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: REMINDER_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  )
  const date = `${parts.year}-${parts.month}-${parts.day}`
  const weekday = ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1
  return { date, weekday, minutes: Number(parts.hour) * 60 + Number(parts.minute) }
}

/** Момент начала этого дня в школе. В Душанбе нет перехода на летнее время: всегда UTC+5. */
export const schoolDayStart = (date: string): Date => new Date(`${date}T00:00:00+05:00`)

/** Сейчас время утренней отправки? Задание, пролежавшее полдня или с прошлой ночи, не отправляем. */
export function isSendTime(minutes: number, time: ReminderTime): boolean {
  const at = toMinutes(time)
  return minutes >= at - EARLY_TOLERANCE_MINUTES && minutes <= at + LATE_LIMIT_MINUTES
}

/** Пора второму напоминанию: срок наступил, и не больше часа назад. */
export const isFollowupDue = (minutes: number, due: number): boolean =>
  minutes >= due && minutes <= due + FOLLOWUP_LATE_LIMIT_MINUTES

/**
 * Каникулы: у школы заведены учебные периоды (четверти), и сегодня не входит ни в один.
 * Периоды не заведены — не знаем, считаем день учебным. То же правило в итогах месяца (verdict-rules).
 */
export function isOutsideTerms(date: string, terms: { startDate: string; endDate: string }[]): boolean {
  return terms.length > 0 && !terms.some((t) => date >= t.startDate && date <= t.endDate)
}

export interface LessonSlot {
  groupId: string
  teacherId: string | null
  dayOfWeek: number
  /** «HH:mm» */
  endTime: string
}

/**
 * Уроки учителя сегодня по расписанию: null — расписание про него ничего не говорит, [] — сегодня уроков нет.
 *
 * Учителя касаются уроки, закреплённые за ним, и уроки его классов. Если таких нет вовсе — null. Если есть,
 * «его» урок на сегодня — закреплённый за ним либо урок его класса без учителя (может быть его); урок,
 * закреплённый за другим учителем, не в счёт.
 */
export function lessonsToday(
  teacher: { id: string; groupIds: string[] },
  lessons: LessonSlot[],
  weekday: number,
): LessonSlot[] | null {
  const myGroups = new Set(teacher.groupIds)
  const known = lessons.filter((l) => l.teacherId === teacher.id || myGroups.has(l.groupId))
  if (known.length === 0) return null
  return known.filter((l) => l.dayOfWeek === weekday && (l.teacherId === teacher.id || l.teacherId === null))
}

const SATURDAY = 6

/**
 * Выходной ли сегодня у учителя. today — результат lessonsToday.
 *
 * Расписание есть — выходной, если уроков сегодня нет. Расписание про учителя молчит — считаем день учебным, кроме
 * субботы: она учебная не у всех (например, у 5–11 классов уроки есть, а у 1–4 нет), поэтому в субботу
 * напоминаем только тем, чей урок виден в расписании.
 */
export function isDayOff(today: unknown[] | null, weekday: number): boolean {
  return today ? today.length === 0 : weekday === SATURDAY
}

/** Конец последнего урока в минутах от полуночи. null — ни у одного урока нет понятного времени. */
export function lastLessonEnd(lessons: { endTime: string }[]): number | null {
  const ends = lessons.flatMap((l) => {
    const match = /^([01]?\d|2[0-3]):([0-5]\d)/.exec(l.endTime)
    return match ? [Number(match[1]) * 60 + Number(match[2])] : []
  })
  return ends.length ? Math.max(...ends) : null
}
