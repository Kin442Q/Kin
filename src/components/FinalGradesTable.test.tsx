import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { App as AntdApp } from 'antd'

const api = vi.hoisted(() => ({ year: vi.fn(), setYear: vi.fn() }))
vi.mock('../api/termGradesApi', () => ({ termGradesApi: api }))

import FinalGradesTable, { periodValue } from './FinalGradesTable'

const calc = (value: number | null) => ({ value, average: value, count: value ? 3 : 0, asOf: null, reason: value ? null : 'NO_GRADES' })
const mark = (calculated: number | null, manual?: number) => ({
  studentId: 'c1',
  value: manual ?? calculated,
  source: manual ? 'TEACHER' : calculated ? 'SYSTEM' : null,
  date: null,
  manual: manual ? { value: manual, setAt: '2027-01-02T00:00:00.000Z', setBy: null } : null,
  calculated: calc(calculated),
})
const q = (number: number, started: boolean, term = true) => ({
  number,
  term: term ? { id: `q${number}`, name: '', startDate: '2026-11-10', endDate: '2026-12-31' } : null,
  started,
  finished: started,
})
/** 1 четверти в школе нет, 2-я посчитана по журналу, 3 и 4 впереди. */
const DATA = {
  scaleMax: 10,
  schoolYear: 2026,
  quarters: [q(1, true, false), q(2, true), q(3, false), q(4, false)],
  items: [{ studentId: 'c1', quarters: [null, mark(7), mark(null), mark(null)], half1: null, half2: null, year: null }],
}
const students = [{ id: 'c1', firstName: 'Шер', lastName: 'Рустамов' }]
const view = (canGrade = true, onDirtyChange = vi.fn(), onSaved = vi.fn()) => {
  render(
    <AntdApp>
      <FinalGradesTable groupId="g" subjectId="s" students={students} canGrade={canGrade} onDirtyChange={onDirtyChange} onSaved={onSaved} />
    </AntdApp>,
  )
  return { onDirtyChange, onSaved }
}
const first = () => screen.findByLabelText('1 четверть: Рустамов Шер')

describe('Итоговые оценки класса', () => {
  beforeEach(() => {
    api.year.mockReset().mockResolvedValue(DATA)
    api.setYear.mockReset()
  })

  it('среднее итогов, половина — вверх; без одной четверти оценки нет', () => {
    expect(periodValue([8, 7])).toBe(8)
    expect(periodValue([5, 4, 4, 4])).toBe(4)
    expect(periodValue([5, null])).toBeNull()
  })

  it('вписали итог 1 четверти — полугодовая видна сразу, сохраняется только изменённое', async () => {
    api.setYear.mockResolvedValue({ ...DATA, items: [{ ...DATA.items[0], quarters: [mark(null, 8), mark(7), mark(null), mark(null)] }] })
    const { onDirtyChange, onSaved } = view()
    const input = await first()
    expect(screen.getByLabelText('1 полугодие: Рустамов Шер')).toHaveTextContent('—')

    fireEvent.change(input, { target: { value: '8' } })
    expect(screen.getByLabelText('1 полугодие: Рустамов Шер')).toHaveTextContent('8')
    expect(screen.getByLabelText('Годовая: Рустамов Шер')).toHaveTextContent('—')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить (1)' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(api.setYear).toHaveBeenCalledWith({ groupId: 'g', subjectId: 's', marks: [{ studentId: 'c1', quarter: 1, value: 8 }] })
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('оценка вне шкалы не сохраняется; будущую четверть заполнить нельзя', async () => {
    view()
    fireEvent.change(await first(), { target: { value: '11' } })
    expect(screen.getByText('Оценка должна быть целым числом от 1 до 10')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить (1)' })).toBeDisabled()
    expect(screen.queryByLabelText('3 четверть: Рустамов Шер')).not.toBeInTheDocument()
  })

  it('ошибка сохранения не стирает введённое', async () => {
    api.setYear.mockRejectedValue({ response: { data: { message: 'Нет связи' } } })
    view()
    fireEvent.change(await first(), { target: { value: '8' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить (1)' }))
    await screen.findByText('Нет связи')
    expect(await first()).toHaveValue('8')
  })

  it('директор только смотрит', async () => {
    view(false)
    await screen.findByText('Рустамов Шер')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Сохранить/ })).not.toBeInTheDocument()
  })
})
