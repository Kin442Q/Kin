import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

// Четверть: 2 ноября — 28 декабря 2026. Предмет идёт по понедельникам и средам.
const TERM = { id: 't2', name: '2 четверть', type: 'QUARTER', startDate: '2026-11-02', endDate: '2026-12-28' }

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(async () => ({ data: {} })),
  delete: vi.fn(async () => ({ data: {} })),
}))
vi.mock('../api', () => ({ http }))
vi.mock('../api/termsApi', () => ({
  termsApi: { list: async () => [TERM] },
}))
// Итоги четверти здесь не проверяются (см. GradesPage.term.test.tsx).
vi.mock('../api/termGradesApi', () => ({
  termGradesApi: { list: async () => ({ scaleMax: 10, items: [] }) },
}))

import { App as AntdApp } from 'antd'
import GradesPage from './GradesPage'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'

// Две оценки: 2 ноября (10) и 7 декабря (6).
const GRADES = [
  { id: 'g1', studentId: 'c1', subjectId: 's1', value: 10, type: 'CLASSWORK', date: '2026-11-02', comment: null, authorId: 'u1' },
  { id: 'g2', studentId: 'c1', subjectId: 's1', value: 6, type: 'CLASSWORK', date: '2026-12-07', comment: null, authorId: 'u1' },
]

const dayColumns = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('.gj-date-d')).map((e) => e.textContent)

async function pickOption(container: HTMLElement, selectIndex: number, optionText: string) {
  const selects = container.querySelectorAll('.ant-select')
  fireEvent.mouseDown(selects[selectIndex].querySelector('.ant-select-selector') as Element)
  const option = await screen.findByTitle(optionText, undefined, { timeout: 4000 })
  fireEvent.click(option)
}

async function openJournal() {
  const view = render(
    <AntdApp>
      <GradesPage />
    </AntdApp>,
  )
  // фильтры появляются, когда загрузились предметы
  await waitFor(() => expect(view.container.querySelectorAll('.ant-select').length).toBe(3), { timeout: 4000 })
  await pickOption(view.container, 0, '11b') // класс
  await pickOption(view.container, 1, 'Алгебра') // предмет
  await waitFor(() => expect(dayColumns(view.container).length).toBeGreaterThan(0), { timeout: 4000 })
  return view
}

describe('Журнал оценок: одна оценка в день', () => {
  beforeEach(() => {
    http.get.mockReset()
    http.get.mockImplementation(async (url: string) => {
      if (url === '/v1/subjects') return { data: [{ id: 's1', name: 'Алгебра', color: '#3B8FBF' }] }
      if (url === '/v1/schedule') return { data: [{ dayOfWeek: 1, subjectId: 's1' }, { dayOfWeek: 3, subjectId: 's1' }] }
      if (url === '/v1/grades') return { data: GRADES }
      return { data: [] }
    })
    useAuthStore.setState({
      user: { id: 'u1', fullName: 'Учитель', email: 't@x.tj', role: 'TEACHER', kindergartenId: 'k1' } as never,
      token: 'tok',
    })
    useDataStore.setState({
      groups: [{ id: 'g1', name: '11b' }] as never,
      children: [{ id: 'c1', firstName: 'Sher', lastName: 'Rustamov', groupId: 'g1' }] as never,
    })
  })

  const cell = (container: HTMLElement, day: string) =>
    container.querySelector(`td[data-date="${day}"]`) as HTMLElement
  const ALREADY = 'За этот день уже есть оценка. Чтобы исправить, удалите её и поставьте новую.'

  it('нажатие в клетке, где уже есть оценка, не открывает окно второй оценки и объясняет почему', async () => {
    const { container } = await openJournal()
    fireEvent.click(cell(container, '2026-11-02'))
    expect(await screen.findByText(ALREADY)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(http.post).not.toHaveBeenCalled()
  })

  it('в окне выбрана дата, где оценка уже есть: «Поставить» выключена и видно причину', async () => {
    const { container } = await openJournal()
    fireEvent.click(cell(container, '2026-11-04')) // пустая клетка
    const ok = await screen.findByRole('button', { name: 'Поставить' })
    expect(ok).not.toBeDisabled()
    expect(screen.queryByText(ALREADY)).not.toBeInTheDocument()

    const date = document.querySelector('.ant-modal .ant-picker input') as HTMLInputElement
    fireEvent.mouseDown(date)
    fireEvent.focus(date)
    fireEvent.change(date, { target: { value: '02.11.2026' } })
    fireEvent.keyDown(date, { key: 'Enter', keyCode: 13 })

    expect(await screen.findByText(ALREADY)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Поставить' })).toBeDisabled()
    expect(http.post).not.toHaveBeenCalled()
  })
})
