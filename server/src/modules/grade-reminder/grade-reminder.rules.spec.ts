/// <reference types="jest" />
import {
  isDayOff,
  isFollowupDue,
  isOutsideTerms,
  isSendTime,
  lastLessonEnd,
  lessonsToday,
  parseDelayMinutes,
  parseReminderTime,
  reminderCron,
  schoolClock,
  schoolDayStart,
} from './grade-reminder.rules'

describe('время напоминания', () => {
  it('по умолчанию 08:30; понимает «8:30» и «18:00»', () => {
    expect(parseReminderTime(undefined)).toEqual({ time: { hour: 8, minute: 30 }, invalid: false })
    expect(parseReminderTime('')).toEqual({ time: { hour: 8, minute: 30 }, invalid: false })
    expect(parseReminderTime('8:30').time).toEqual({ hour: 8, minute: 30 })
    expect(parseReminderTime(' 18:00 ').time).toEqual({ hour: 18, minute: 0 })
  })

  it('off выключает, опечатка даёт 08:30 с пометкой', () => {
    expect(parseReminderTime('OFF')).toEqual({ time: null, invalid: false })
    expect(parseReminderTime('8.30')).toEqual({ time: { hour: 8, minute: 30 }, invalid: true })
    expect(parseReminderTime('25:00').invalid).toBe(true)
  })

  it('расписание очереди без воскресенья', () => {
    expect(reminderCron({ hour: 8, minute: 30 })).toBe('30 8 * * 1-6')
  })

  it('день и время считаются по Душанбе (UTC+5)', () => {
    // 2026-12-02 22:00 UTC — в Душанбе уже четверг 3 декабря, 03:00
    expect(schoolClock(new Date('2026-12-02T22:00:00Z'))).toEqual({ date: '2026-12-03', weekday: 4, minutes: 180 })
    expect(schoolClock(new Date('2026-12-05T19:00:00Z'))).toEqual({ date: '2026-12-06', weekday: 7, minutes: 0 })
  })

  it('отправляет вовремя и с опозданием до 3 часов, но не раньше и не вечером', () => {
    const at = { hour: 8, minute: 30 }
    expect(isSendTime(8 * 60 + 30, at)).toBe(true)
    expect(isSendTime(8 * 60 + 29, at)).toBe(true)
    expect(isSendTime(11 * 60 + 30, at)).toBe(true)
    expect(isSendTime(11 * 60 + 31, at)).toBe(false)
    expect(isSendTime(7 * 60, at)).toBe(false)
    expect(isSendTime(20 * 60, at)).toBe(false)
  })
})

describe('каникулы', () => {
  const terms = [
    { startDate: '2026-09-01', endDate: '2026-10-31' },
    { startDate: '2026-11-09', endDate: '2026-12-26' },
  ]

  it('между четвертями — каникулы, первый и последний день четверти — учебные', () => {
    expect(isOutsideTerms('2026-11-05', terms)).toBe(true)
    expect(isOutsideTerms('2026-11-09', terms)).toBe(false)
    expect(isOutsideTerms('2026-12-26', terms)).toBe(false)
    expect(isOutsideTerms('2026-12-28', terms)).toBe(true)
  })

  it('четверти не заведены — день считается учебным', () => {
    expect(isOutsideTerms('2026-07-15', [])).toBe(false)
  })
})

describe('уроки по расписанию', () => {
  const teacher = { id: 't1', groupIds: ['g1'] }
  const lesson = (dayOfWeek: number, teacherId: string | null, groupId = 'g1', endTime = '12:00') => ({
    dayOfWeek,
    teacherId,
    groupId,
    endTime,
  })

  it('расписания про учителя нет — null (напоминаем)', () => {
    expect(lessonsToday(teacher, [], 6)).toBeNull()
    expect(lessonsToday(teacher, [lesson(1, 't2', 'g9')], 6)).toBeNull()
  })

  it('свой урок сегодня есть, в другом классе тоже считается', () => {
    expect(lessonsToday(teacher, [lesson(4, 't1', 'g9')], 4)).toHaveLength(1)
  })

  it('уроки только в другие дни — сегодня уроков нет', () => {
    expect(lessonsToday(teacher, [lesson(1, 't1'), lesson(2, null)], 4)).toEqual([])
  })

  it('сегодня в его классе урок только у другого учителя — уроков нет', () => {
    expect(lessonsToday(teacher, [lesson(4, 't2'), lesson(1, 't1')], 4)).toEqual([])
  })

  it('урок его класса без учителя в расписании может быть его', () => {
    expect(lessonsToday(teacher, [lesson(4, null)], 4)).toHaveLength(1)
  })

  it('выходной: уроков по расписанию нет, а без расписания — только суббота', () => {
    expect(isDayOff([], 3)).toBe(true)
    expect(isDayOff([lesson(6, 't1')], 6)).toBe(false)
    expect(isDayOff(null, 5)).toBe(false)
    expect(isDayOff(null, 6)).toBe(true)
  })

  it('конец последнего урока; непонятное время не в счёт', () => {
    expect(lastLessonEnd([{ endTime: '09:15' }, { endTime: '13:40' }, { endTime: '11:00' }])).toBe(13 * 60 + 40)
    expect(lastLessonEnd([{ endTime: '8:45' }, { endTime: 'после обеда' }])).toBe(8 * 60 + 45)
    expect(lastLessonEnd([{ endTime: '' }])).toBeNull()
  })
})

describe('второе напоминание', () => {
  it('задержка: по умолчанию 15 минут, off выключает, опечатка даёт 15 с пометкой', () => {
    expect(parseDelayMinutes(undefined)).toEqual({ minutes: 15, invalid: false })
    expect(parseDelayMinutes('45')).toEqual({ minutes: 45, invalid: false })
    expect(parseDelayMinutes('0').minutes).toBe(0)
    expect(parseDelayMinutes('off')).toEqual({ minutes: null, invalid: false })
    expect(parseDelayMinutes('полчаса')).toEqual({ minutes: 15, invalid: true })
    expect(parseDelayMinutes('999').invalid).toBe(true)
  })

  it('время без расписания имеет своё значение по умолчанию', () => {
    expect(parseReminderTime(undefined, '15:00').time).toEqual({ hour: 15, minute: 0 })
    expect(parseReminderTime('abc', '15:00')).toEqual({ time: { hour: 15, minute: 0 }, invalid: true })
  })

  it('пора — с наступления срока и ещё час', () => {
    expect(isFollowupDue(734, 735)).toBe(false)
    expect(isFollowupDue(735, 735)).toBe(true)
    expect(isFollowupDue(795, 735)).toBe(true)
    expect(isFollowupDue(796, 735)).toBe(false)
  })

  it('день школы начинается в полночь по Душанбе', () => {
    expect(schoolDayStart('2026-12-03').toISOString()).toBe('2026-12-02T19:00:00.000Z')
  })
})
