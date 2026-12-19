import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'

import type { CompareItem } from './charts'
import CompareList, { sortCompareItems } from './CompareList'

const item = (name: string, extra: Partial<CompareItem> = {}): CompareItem => ({
  id: name,
  name,
  quality: null,
  success: null,
  attendanceRate: null,
  ...extra,
})

describe('sortCompareItems: порядок мест в списке', () => {
  it('лучшие сверху, места совсем без данных в конце', () => {
    const sorted = sortCompareItems([
      item('Пустая'),
      item('Слабая', { quality: 40, success: 60, attendanceRate: 50 }),
      item('Сильная', { quality: 90, success: 95, attendanceRate: 92 }),
      item('Только посещаемость', { attendanceRate: 70 }),
    ])
    expect(sorted.map((i) => i.name)).toEqual(['Сильная', 'Только посещаемость', 'Слабая', 'Пустая'])
  })

  it('исходный список не меняется', () => {
    const items = [item('Б', { quality: 10 }), item('А', { quality: 90 })]
    sortCompareItems(items)
    expect(items.map((i) => i.name)).toEqual(['Б', 'А'])
  })
})

describe('CompareList: список с полосками', () => {
  it('у места без оценок написано «нет данных», а не пропуск', () => {
    render(<CompareList items={[item('Мактаби 8', { quality: 80, success: 97, attendanceRate: 67 }), item('Школа 12', { attendanceRate: 71 })]} />)
    expect(screen.getByText('Мактаби 8')).toBeInTheDocument()
    expect(screen.getByText('Школа 12')).toBeInTheDocument()
    // у «Школы 12» нет качества знаний и успеваемости
    expect(screen.getAllByText('нет данных')).toHaveLength(2)
    expect(screen.getByText('71 %')).toBeInTheDocument()
  })

  it('данных нет ни у одного места — заглушка', () => {
    render(<CompareList items={[item('Пустая')]} />)
    expect(screen.getByText('Нет данных для сравнения.')).toBeInTheDocument()
  })
})
