// Календарь журнала в приложении: в какие дни учителю можно поставить оценку или «не был».
// У приложения нет своего раннера тестов, поэтому чистая логика проверяется здесь.
import { describe, expect, it } from 'vitest'

import { readFileSync } from 'node:fs'
import ts from 'typescript'
import type { LessonDayRules } from '../../mobile/src/lib/lessonDays'

// Исходник читаем с диска и переводим сами: у приложения свой tsconfig (expo), а на CI сайта его пакеты не ставятся
const source = readFileSync('mobile/src/lib/lessonDays.ts', 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } })
const lib = { exports: {} as typeof import('../../mobile/src/lib/lessonDays') }
new Function('module', 'exports', compiled.outputText)(lib, lib.exports)
const { addDays, addMonths, dayStatus, findLessonDay, lessonWeekdays, monthCells, weekdayOf } = lib.exports

const lesson = (dayOfWeek: number, subjectId: string | null, teacherId: string | null = null) => ({
  dayOfWeek,
  teacherId,
  subject: subjectId ? { id: subjectId } : null,
})

/** Сегодня четверг 3 декабря 2026; урок по понедельникам и четвергам. */
const rules = (patch: Partial<LessonDayRules> = {}): LessonDayRules => ({
  today: '2026-12-03',
  weekdays: new Set([1, 4]),
  terms: [],
  graded: new Set(),
  ...patch,
})

describe('дни недели урока', () => {
  it('только выбранный предмет', () => {
    const list = [lesson(1, 'bio'), lesson(4, 'bio'), lesson(2, 'math'), lesson(3, null)]
    expect(lessonWeekdays(list, 'bio', 't1')).toEqual(new Set([1, 4]))
  })

  it('свои и без учителя; чужие часы предмета не в счёт', () => {
    const list = [lesson(1, 'eng', 't1'), lesson(2, 'eng', 't2'), lesson(5, 'eng')]
    expect(lessonWeekdays(list, 'eng', 't1')).toEqual(new Set([1, 5]))
  })

  it('все часы записаны на другого — берём часы предмета, а не закрываем весь календарь', () => {
    expect(lessonWeekdays([lesson(2, 'eng', 't2')], 'eng', 't1')).toEqual(new Set([2]))
  })

  it('предмета в расписании нет — null', () => {
    expect(lessonWeekdays([lesson(2, 'math')], 'bio', 't1')).toBeNull()
  })
})

describe('какой день можно выбрать', () => {
  it('день урока — да, день без урока — нет, будущий — нет', () => {
    expect(dayStatus('2026-12-03', rules())).toBe('ok')
    expect(dayStatus('2026-11-30', rules())).toBe('ok')
    expect(dayStatus('2026-12-01', rules())).toBe('no-lesson')
    expect(dayStatus('2026-12-07', rules())).toBe('future')
  })

  it('пример владельца: 15 сентября (вторник) без урока по вторникам закрыт, с уроком открыт', () => {
    expect(weekdayOf('2026-09-15')).toBe(2)
    expect(dayStatus('2026-09-15', rules())).toBe('no-lesson')
    expect(dayStatus('2026-09-15', rules({ weekdays: new Set([2]) }))).toBe('ok')
  })

  it('вне учебных периодов — каникулы; даты периодов приходят и со временем', () => {
    const terms = [{ startDate: '2026-09-01T00:00:00.000Z', endDate: '2026-10-31T00:00:00.000Z' }]
    expect(dayStatus('2026-10-29', rules({ terms }))).toBe('ok')
    expect(dayStatus('2026-11-05', rules({ terms }))).toBe('holiday')
  })

  it('день, где оценки уже есть, открыт всегда (перенесённый урок)', () => {
    const graded = new Set(['2026-12-01', '2026-12-08'])
    expect(dayStatus('2026-12-01', rules({ graded }))).toBe('ok')
    // но не будущий
    expect(dayStatus('2026-12-08', rules({ graded }))).toBe('future')
  })

  it('расписания нет — открыты все прошедшие дни, кроме воскресенья', () => {
    const open = rules({ weekdays: null })
    expect(dayStatus('2026-12-01', open)).toBe('ok')
    expect(dayStatus('2026-11-28', open)).toBe('ok')
    expect(dayStatus('2026-11-29', open)).toBe('no-lesson')
  })
})

describe('соседний день урока', () => {
  it('стрелки прыгают по дням урока и не уходят в будущее', () => {
    expect(findLessonDay('2026-12-02', -1, rules())).toBe('2026-11-30')
    expect(findLessonDay('2026-12-01', 1, rules())).toBe('2026-12-03')
    expect(findLessonDay('2026-12-04', 1, rules())).toBeNull()
  })

  it('дней урока нет совсем — null', () => {
    expect(findLessonDay('2026-12-03', -1, rules({ weekdays: new Set() }))).toBeNull()
  })
})

describe('сетка месяца', () => {
  it('неделя с понедельника: перед 1 декабря 2026 (вторник) одна пустая клетка', () => {
    const cells = monthCells('2026-12')
    expect(cells.slice(0, 3)).toEqual([null, '2026-12-01', '2026-12-02'])
    expect(cells).toHaveLength(32)
    expect(cells[31]).toBe('2026-12-31')
  })

  it('сдвиг дней и месяцев через границу года', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addMonths('2027-01', -1)).toBe('2026-12')
  })
})
