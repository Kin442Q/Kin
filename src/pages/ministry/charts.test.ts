import { describe, expect, it } from 'vitest'

import type { TrendPoint } from '../../api/ministryApi'
import { COMPARE_LIMIT, SCORE_LIMIT, compareData, schoolScores, trendData, type CompareItem } from './charts'

const week = (weekStart: string, over: Partial<TrendPoint> = {}): TrendPoint => ({
  weekStart,
  gradesCount: 10,
  avgPercent: 80,
  quality: 70,
  attendanceMarks: 100,
  attendanceRate: 90,
  ...over,
})

describe('trendData: недели → точки линий', () => {
  it('три линии на неделю, подписи — «день.месяц»', () => {
    const data = trendData([week('2026-10-12')])
    expect(data).toHaveLength(3)
    expect(data.map((d) => d.week)).toEqual(['12.10', '12.10', '12.10'])
    expect(data.map((d) => d.value)).toEqual([80, 70, 90])
  })

  it('нет данных — точки нет, а не ноль', () => {
    const data = trendData([week('2026-10-19', { avgPercent: null, quality: null })])
    expect(data).toHaveLength(1)
    expect(data[0].value).toBe(90)
    expect(trendData([week('2026-10-19', { avgPercent: null, quality: null, attendanceRate: null })])).toEqual([])
  })

  it('ноль — это настоящее значение, его не теряем', () => {
    expect(trendData([week('2026-10-19', { avgPercent: 0, quality: null, attendanceRate: null })])).toHaveLength(1)
  })
})

const school = (name: string, avgPercent: number | null, scaleMismatch = false) => ({ id: name, name, avgPercent, flags: { scaleMismatch } })
const names = (list: Array<{ name: string }>) => list.map((s) => s.name)

describe('schoolScores: самые высокие и самые низкие баллы', () => {
  it('высокие — от лучшей школы, низкие — от самой слабой, без повторов', () => {
    const r = schoolScores([school('Б', 60), school('А', 95), school('В', 30), school('Г', 80)])
    expect(names(r.high)).toEqual(['А', 'Г'])
    expect(names(r.low)).toEqual(['В', 'Б'])
    expect(r.between).toBe(0)
  })

  it('школ много — по краям не больше лимита, остальные посчитаны', () => {
    const r = schoolScores(Array.from({ length: 14 }, (_, i) => school(`Школа ${i}`, 40 + i)))
    expect(r.high).toHaveLength(SCORE_LIMIT)
    expect(r.low).toHaveLength(SCORE_LIMIT)
    expect(r.between).toBe(4)
    expect(r.high[0].value).toBe(53)
    expect(r.low[0].value).toBe(40)
  })

  it('неверная шкала и пустой журнал не сравниваются с остальными', () => {
    const r = schoolScores([school('А', 170.7, true), school('Б', 85), school('В', null)])
    expect(names(r.high)).toEqual(['Б'])
    expect(r.low).toEqual([])
    expect(r.scale).toEqual(['А'])
    expect(r.none).toBe(1)
  })
})

const item = (name: string, over: Partial<CompareItem> = {}): CompareItem => ({
  id: name,
  name,
  quality: 70,
  success: 95,
  attendanceRate: 88,
  ...over,
})

describe('compareData: места → столбцы', () => {
  it('три показателя на место', () => {
    const data = compareData([item('Хорог')])
    expect(data.map((d) => d.metric)).toEqual(['Качество знаний', 'Успеваемость', 'Посещаемость'])
    expect(data.every((d) => d.place === 'Хорог')).toBe(true)
  })

  it('нет данных — столбца нет', () => {
    expect(compareData([item('Рушан', { quality: null, success: null })]).map((d) => d.metric)).toEqual(['Посещаемость'])
    expect(compareData([item('Пшихаво', { quality: null, success: null, attendanceRate: null })])).toEqual([])
  })

  it('больше лимита мест не рисуем: подписи сольются', () => {
    const many = Array.from({ length: COMPARE_LIMIT + 5 }, (_, i) => item(`Место ${i}`))
    const places = new Set(compareData(many).map((d) => d.place))
    expect(places.size).toBe(COMPARE_LIMIT)
  })
})
