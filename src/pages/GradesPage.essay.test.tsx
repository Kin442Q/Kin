import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const TERM = { id: 't2', name: '2 четверть', type: 'QUARTER', startDate: '2026-11-02', endDate: '2026-12-28' }

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(async (_url: string, _body: unknown) => ({ data: {} })),
  delete: vi.fn(async () => ({ data: {} })),
}))
vi.mock('../api', () => ({ http }))
vi.mock('../api/termsApi', () => ({ termsApi: { list: async () => [TERM] } }))
vi.mock('../api/termGradesApi', () => ({
  termGradesApi: { list: async () => ({ scaleMax: 10, items: [] }) },
}))

import { App as AntdApp } from 'antd'
import GradesPage from './GradesPage'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'

const ESSAY_GRADE = {
  id: 'g1', studentId: 'c1', subjectId: 's1', value: 9, type: 'OTHER', essayParts: [8, 10],
  date: '2026-11-02', comment: null, authorId: 'u1',
}

async function pickOption(selector: Element, optionText: string) {
  fireEvent.mouseDown(selector.querySelector('.ant-select-selector') as Element)
  fireEvent.click(await screen.findByTitle(optionText, undefined, { timeout: 4000 }))
}

async function openJournal() {
  const view = render(
    <AntdApp>
      <GradesPage />
    </AntdApp>,
  )
  await waitFor(() => expect(view.container.querySelectorAll('.ant-select').length).toBe(3), { timeout: 4000 })
  const selects = view.container.querySelectorAll('.ant-select')
  await pickOption(selects[0], '11b')
  await pickOption(selects[1], 'Русский язык')
  await waitFor(() => expect(view.container.querySelector('.gj-grade')).toBeTruthy(), { timeout: 4000 })
  return view
}

describe('Журнал оценок: изложение', () => {
  beforeEach(() => {
    http.post.mockClear()
    http.get.mockReset()
    http.get.mockImplementation(async (url: string) => {
      if (url === '/v1/subjects') return { data: [{ id: 's1', name: 'Русский язык', color: '#3B8FBF' }] }
      if (url === '/v1/schedule') return { data: [{ dayOfWeek: 1, subjectId: 's1' }] }
      if (url === '/v1/grades') return { data: [ESSAY_GRADE] }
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

  it('у оценки за изложение видно, из чего получился итог', async () => {
    const { container } = await openJournal()
    expect(container.querySelector('.gj-grade')?.getAttribute('title')).toContain('Изложение: 8 и 10')
  })

  it('две оценки → среднее и итог на экране, на сервер уходят обе оценки', async () => {
    const { container } = await openJournal()
    fireEvent.click(container.querySelector('td[data-date="2026-11-09"]') as Element)
    const dialog = await screen.findByRole('dialog', undefined, { timeout: 4000 })
    await pickOption(dialog.querySelector('.ant-select') as Element, 'Изложение')

    // пока оценки не введены, объясняем правило и не отправляем
    expect(screen.getByRole('status')).toHaveTextContent('без округления')
    fireEvent.change(await screen.findByLabelText('Оценка 1'), { target: { value: '6' } })
    fireEvent.change(screen.getByLabelText('Оценка 2'), { target: { value: '7' } })

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('(6 + 7) ÷ 2 = 6,5'))
    fireEvent.click(screen.getByRole('button', { name: 'Поставить' }))

    await waitFor(() => expect(http.post).toHaveBeenCalledTimes(1), { timeout: 4000 })
    expect(http.post.mock.calls[0][1]).toEqual({
      studentId: 'c1', subjectId: 's1', essayParts: [6, 7], date: '2026-11-09', comment: undefined,
    })
  })

  it('дробный итог виден в журнале как есть, с запятой', async () => {
    http.get.mockImplementation(async (url: string) => {
      if (url === '/v1/subjects') return { data: [{ id: 's1', name: 'Русский язык', color: '#3B8FBF' }] }
      if (url === '/v1/schedule') return { data: [{ dayOfWeek: 1, subjectId: 's1' }] }
      if (url === '/v1/grades') return { data: [{ ...ESSAY_GRADE, value: 6.5, essayParts: [6, 7] }] }
      return { data: [] }
    })
    const { container } = await openJournal()
    expect(container.querySelector('.gj-grade')).toHaveTextContent('6,5')
  })

  it('без второй оценки изложение не сохраняется', async () => {
    const { container } = await openJournal()
    fireEvent.click(container.querySelector('td[data-date="2026-11-09"]') as Element)
    const dialog = await screen.findByRole('dialog', undefined, { timeout: 4000 })
    await pickOption(dialog.querySelector('.ant-select') as Element, 'Изложение')
    fireEvent.change(await screen.findByLabelText('Оценка 1'), { target: { value: '6' } })
    fireEvent.click(screen.getByRole('button', { name: 'Поставить' }))

    expect(await screen.findByText('Введите оценку', undefined, { timeout: 4000 })).toBeInTheDocument()
    expect(http.post).not.toHaveBeenCalled()
  })
})
