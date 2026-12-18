import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Четверть: 2 ноября — 28 декабря 2026. Оба предмета идут по понедельникам.
const TERM = { id: 't2', name: '2 четверть', type: 'QUARTER', startDate: '2026-11-02', endDate: '2026-12-28' }

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(async () => ({ data: {} })),
  delete: vi.fn(async () => ({ data: {} })),
}))
const termList = vi.hoisted(() => vi.fn())
vi.mock('../api', () => ({ http }))
vi.mock('../api/termsApi', () => ({
  termsApi: { list: async () => [TERM] },
}))
vi.mock('../api/termGradesApi', () => ({
  termGradesApi: { list: termList },
}))

import { App as AntdApp } from 'antd'
import GradesPage from './GradesPage'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'

// У Алгебры у ученика одна оценка (10), у Геометрии — другая (6).
const ALGEBRA = [
  { id: 'g1', studentId: 'c1', subjectId: 's1', value: 10, type: 'CLASSWORK', date: '2026-11-02', comment: null, authorId: 'u1' },
]
const GEOMETRY = [
  { id: 'g2', studentId: 'c1', subjectId: 's2', value: 6, type: 'CLASSWORK', date: '2026-11-09', comment: null, authorId: 'u1' },
]

// Каждый запрос оценок висит, пока тест сам не ответит (или не откажет).
type GradesCall = { subjectId: string; resolve: (rows: unknown[]) => void; reject: () => void }
let calls: GradesCall[] = []

async function pickOption(container: HTMLElement, selectIndex: number, optionText: string) {
  const selects = container.querySelectorAll('.ant-select')
  fireEvent.mouseDown(selects[selectIndex].querySelector('.ant-select-selector') as Element)
  const option = await screen.findByTitle(optionText, undefined, { timeout: 20000 })
  fireEvent.click(option)
}

const skeleton = (c: HTMLElement) => c.querySelector('[aria-busy="true"]')
const dayColumns = (c: HTMLElement) => c.querySelectorAll('.gj-date-d').length
const gradeValues = (c: HTMLElement) => Array.from(c.querySelectorAll('.gj-grade')).map((e) => e.textContent)

async function openClass() {
  const view = render(
    <AntdApp>
      <GradesPage />
    </AntdApp>,
  )
  await waitFor(() => expect(view.container.querySelectorAll('.ant-select').length).toBe(3), { timeout: 20000 })
  await pickOption(view.container, 0, '11b') // класс
  return view
}

const answer = async (index: number, rows: unknown[]) => {
  await act(async () => {
    calls[index].resolve(rows)
  })
}

describe('Журнал оценок: скелетон при смене предмета', () => {
  beforeEach(() => {
    calls = []
    http.get.mockReset()
    http.post.mockClear()
    http.get.mockImplementation(async (url: string, cfg?: { params?: { subjectId?: string } }) => {
      if (url === '/v1/subjects') {
        return {
          data: [
            { id: 's1', name: 'Алгебра', color: '#3B8FBF' },
            { id: 's2', name: 'Геометрия', color: '#BF8F3B' },
          ],
        }
      }
      if (url === '/v1/schedule') return { data: [{ dayOfWeek: 1, subjectId: 's1' }, { dayOfWeek: 1, subjectId: 's2' }] }
      if (url === '/v1/grades') {
        return new Promise((resolve, reject) =>
          calls.push({
            subjectId: String(cfg?.params?.subjectId),
            resolve: (rows) => resolve({ data: rows }),
            reject: () => reject({ response: { data: { message: 'Сбой' } } }),
          }),
        )
      }
      return { data: [] }
    })
    termList.mockReset()
    termList.mockImplementation(async () => ({ scaleMax: 10, items: [] }))
    useAuthStore.setState({
      user: { id: 'u1', fullName: 'Учитель', email: 't@x.tj', role: 'TEACHER', kindergartenId: 'k1' } as never,
      token: 'tok',
    })
    useDataStore.setState({
      groups: [{ id: 'g1', name: '11b' }] as never,
      children: [{ id: 'c1', firstName: 'Sher', lastName: 'Rustamov', groupId: 'g1' }] as never,
    })
  })

  it('пока оценки грузятся, вместо таблицы скелетон: имена учеников настоящие, оценок и уроков ещё нет', async () => {
    const { container } = await openClass()
    await pickOption(container, 1, 'Алгебра')
    await waitFor(() => expect(calls.length).toBe(1), { timeout: 20000 })

    expect(skeleton(container)).not.toBeNull()
    expect(skeleton(container)!.textContent).toContain('Sher Rustamov')
    expect(dayColumns(container)).toBe(0)
    expect(gradeValues(container)).toEqual([])

    await answer(0, ALGEBRA)
    await waitFor(() => expect(skeleton(container)).toBeNull(), { timeout: 20000 })
    expect(dayColumns(container)).toBeGreaterThan(0)
    expect(gradeValues(container)).toEqual(['10'])
  })

  it('смена предмета: оценки прежнего предмета не остаются на экране, пока грузятся новые', async () => {
    const { container } = await openClass()
    await pickOption(container, 1, 'Алгебра')
    await waitFor(() => expect(calls.length).toBe(1), { timeout: 20000 })
    await answer(0, ALGEBRA)
    await waitFor(() => expect(gradeValues(container)).toEqual(['10']), { timeout: 20000 })

    await pickOption(container, 1, 'Геометрия')
    await waitFor(() => expect(calls.length).toBe(2), { timeout: 20000 })
    expect(calls[1].subjectId).toBe('s2')
    // новые оценки ещё не пришли: вместо старой «10» скелетон
    expect(skeleton(container)).not.toBeNull()
    expect(gradeValues(container)).toEqual([])

    await answer(1, GEOMETRY)
    await waitFor(() => expect(skeleton(container)).toBeNull(), { timeout: 20000 })
    expect(gradeValues(container)).toEqual(['6'])
  })

  it('поздний ответ прежнего предмета не затирает оценки нового', async () => {
    const { container } = await openClass()
    await pickOption(container, 1, 'Алгебра')
    await waitFor(() => expect(calls.length).toBe(1), { timeout: 20000 })
    await pickOption(container, 1, 'Геометрия')
    await waitFor(() => expect(calls.length).toBe(2), { timeout: 20000 })

    await answer(1, GEOMETRY) // Геометрия ответила первой
    await waitFor(() => expect(gradeValues(container)).toEqual(['6']), { timeout: 20000 })
    await answer(0, ALGEBRA) // Алгебра опоздала
    expect(gradeValues(container)).toEqual(['6'])
    expect(skeleton(container)).toBeNull()
  })

  it('новый предмет не загрузился: оценки прежнего под ним не остаются', async () => {
    const { container } = await openClass()
    await pickOption(container, 1, 'Алгебра')
    await waitFor(() => expect(calls.length).toBe(1), { timeout: 20000 })
    await answer(0, ALGEBRA)
    await waitFor(() => expect(gradeValues(container)).toEqual(['10']), { timeout: 20000 })

    await pickOption(container, 1, 'Геометрия')
    await waitFor(() => expect(calls.length).toBe(2), { timeout: 20000 })
    await act(async () => {
      calls[1].reject()
    })
    await waitFor(() => expect(skeleton(container)).toBeNull(), { timeout: 20000 })
    expect(gradeValues(container)).toEqual([])
    expect(await screen.findByText('Сбой', undefined, { timeout: 20000 })).toBeInTheDocument()
  })

  it('обновление после «Поставить» (тот же предмет) не заменяет таблицу скелетоном', async () => {
    const { container } = await openClass()
    await pickOption(container, 1, 'Алгебра')
    await waitFor(() => expect(calls.length).toBe(1), { timeout: 20000 })
    await answer(0, ALGEBRA)
    await waitFor(() => expect(gradeValues(container)).toEqual(['10']), { timeout: 20000 })

    // 9 ноября — пустая клетка (понедельник)
    fireEvent.click(container.querySelector('td[data-date="2026-11-09"]') as Element)
    fireEvent.click(await screen.findByRole('button', { name: 'Поставить' }, { timeout: 20000 }))
    await waitFor(() => expect(http.post).toHaveBeenCalled(), { timeout: 20000 })
    await waitFor(() => expect(calls.length).toBe(2), { timeout: 20000 }) // повторная загрузка оценок

    expect(skeleton(container)).toBeNull()
    expect(gradeValues(container)).toEqual(['10']) // таблица на месте, не мигает

    await answer(1, [...ALGEBRA, { ...GEOMETRY[0], subjectId: 's1', value: 5 }])
    await waitFor(() => expect(gradeValues(container)).toEqual(['10', '5']), { timeout: 20000 })
  })

  it('колонка «Чет.»: пока итоги четверти грузятся, в ней заглушка, потом значение', async () => {
    let finish: (v: unknown) => void = () => {}
    termList.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    const { container } = await openClass()
    await pickOption(container, 1, 'Алгебра')
    await waitFor(() => expect(calls.length).toBe(1), { timeout: 20000 })
    await answer(0, ALGEBRA)
    await waitFor(() => expect(skeleton(container)).toBeNull(), { timeout: 20000 })

    expect(container.querySelectorAll('td.gj-col-term .gj-sk').length).toBe(1)
    await act(async () => {
      finish({ scaleMax: 10, items: [] })
    })
    await waitFor(() => expect(container.querySelectorAll('td.gj-col-term .gj-sk').length).toBe(0), {
      timeout: 20000,
    })
  })
})
