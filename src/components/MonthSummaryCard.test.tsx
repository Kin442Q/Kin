import { readFileSync } from 'node:fs'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import MonthSummaryCard from './MonthSummaryCard'
import { monthSummary } from '../lib/monthSummary'
import type { ParentGrade } from '../api/parentApi'

let id = 0
const marks = (name: string, month: string, values: number[]): ParentGrade[] =>
  values.map((value, i) => ({
    id: String(id++),
    studentId: 's',
    subjectId: name,
    value,
    type: 'CLASSWORK',
    date: `${month}-0${i + 1}T00:00:00.000Z`,
    comment: null,
    subject: { id: name, name, color: '#000' },
  }))

describe('monthSummary', () => {
  it('самый высокий и самый низкий средний балл; предмет с двумя оценками не в счёт', () => {
    const r = monthSummary(
      [...marks('Алгебра', '2026-12', [9, 10, 9]), ...marks('Физика', '2026-12', [5, 6, 4]), ...marks('Химия', '2026-12', [2, 2])],
      '2026-12',
    )
    expect(r.count).toBe(8)
    expect(r.highest).toMatchObject([{ name: 'Алгебра', average: 9.3 }])
    expect(r.lowest).toMatchObject([{ name: 'Физика', average: 5 }])
  })

  it('одинаковые баллы и один предмет — «низкого» нет', () => {
    const same = monthSummary([...marks('А', '2026-12', [8, 8, 8]), ...marks('Б', '2026-12', [8, 8, 8])], '2026-12')
    expect(same.highest).toHaveLength(2)
    expect(same.lowest).toEqual([])
    expect(monthSummary(marks('А', '2026-12', [3, 3, 3]), '2026-12').lowest).toEqual([])
  })

  it('в приложении тот же расчёт, что на сайте', () => {
    const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
    expect(read('mobile/src/lib/monthSummary.ts')).toBe(read('src/lib/monthSummary.ts'))
  })
})

describe('MonthSummaryCard', () => {
  it('открывает последний месяц с оценками, стрелка ведёт на прошлый', () => {
    render(
      <MonthSummaryCard
        grades={[...marks('Алгебра', '2026-11', [7, 7, 7]), ...marks('Физика', '2026-12', [5, 5, 5]), ...marks('Химия', '2026-12', [9, 9, 9])]}
      />,
    )
    expect(screen.getByText('Самый высокий балл').parentElement).toHaveTextContent('Химия')
    expect(screen.getByText('Самый низкий балл').parentElement).toHaveTextContent('Физика')
    expect(screen.getByRole('button', { name: 'Следующий месяц' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Предыдущий месяц' }))
    expect(screen.getByText('Алгебра')).toBeInTheDocument()
    expect(screen.queryByText('Самый низкий балл')).not.toBeInTheDocument()
  })

  it('оценок мало — так и пишет; оценок нет — ничего не рисует', () => {
    const { rerender, container } = render(<MonthSummaryCard grades={marks('Алгебра', '2026-12', [2])} />)
    expect(screen.getByText(/Оценок пока мало/)).toBeInTheDocument()
    rerender(<MonthSummaryCard grades={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})
