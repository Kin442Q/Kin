// Отметки ученика в журнале на телефоне: порядок по датам и разбивка по месяцам.
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// Файл приложения читаем с диска и переводим сами: у приложения свой tsconfig (expo), на CI его пакеты не ставятся
const compiled = ts.transpileModule(readFileSync('mobile/src/lib/gradeMarks.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
})
const mobile = { exports: {} as typeof import('../../mobile/src/lib/gradeMarks') }
new Function('module', 'exports', compiled.outputText)(mobile, mobile.exports)
const { dayMarks, byMonth, gradeScaleMax } = mobile.exports

const grade = (id: string, date: string, value = 9) => ({ id, date, value })

describe('отметки в карточке ученика', () => {
  it('оценки и пропуски идут вместе по датам', () => {
    const marks = dayMarks(
      [grade('b', '2026-12-04T00:00:00.000Z'), grade('a', '2026-11-06')],
      [{ day: '2026-11-20', status: 'ABSENT' }],
    )
    expect(marks.map((m) => m.day)).toEqual(['2026-11-06', '2026-11-20', '2026-12-04'])
    expect(marks.map((m) => m.key)).toEqual(['a', 'absent-2026-11-20', 'b'])
    expect(marks[1].status).toBe('ABSENT')
    expect(marks[1].grade).toBeUndefined()
  })

  it('две оценки за один день остаются обе, в прежнем порядке', () => {
    const marks = dayMarks([grade('first', '2026-12-04', 10), grade('second', '2026-12-04', 8)], [])
    expect(marks.map((m) => m.grade?.value)).toEqual([10, 8])
  })

  it('за год разложены по месяцам, и разные годы не смешиваются', () => {
    const marks = dayMarks(
      [grade('1', '2025-12-10'), grade('2', '2026-09-02'), grade('3', '2026-09-30'), grade('4', '2026-12-01')],
      [],
    )
    expect(byMonth(marks).map((p) => [p.month, p.marks.length])).toEqual([
      ['2025-12', 1],
      ['2026-09', 2],
      ['2026-12', 1],
    ])
  })

  it('оценка выше 5 значит десятибалльную, даже если в настройке школы пятибалльная', () => {
    expect(gradeScaleMax(5, [4, 7])).toBe(10)
    expect(gradeScaleMax(undefined, [9])).toBe(10)
  })

  it('пока все оценки не выше 5, верим настройке школы', () => {
    expect(gradeScaleMax(10, [4, 5])).toBe(10)
    expect(gradeScaleMax(5, [4, 5])).toBe(5)
    expect(gradeScaleMax(undefined, [4])).toBeUndefined()
    expect(gradeScaleMax(10, [])).toBe(10)
  })

  it('без отметок — пусто', () => {
    expect(dayMarks([], [])).toEqual([])
    expect(byMonth([])).toEqual([])
  })
})
