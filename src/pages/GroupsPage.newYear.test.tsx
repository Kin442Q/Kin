import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { configure, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { App as AntdApp } from 'antd'

const http = vi.hoisted(() => ({ get: vi.fn(async () => ({ data: [] })) }))
vi.mock('../api', () => ({ http }))
vi.mock('../api/schoolYearApi', () => ({
  schoolYearApi: {
    preview: vi.fn(async () => ({
      fingerprint: 'f',
      applyOpen: true,
      repeaters: [],
      lastGrade: 11,
      createFirstGrade: true,
      alreadyDoneAt: null,
      classes: [{ id: 'g1', name: '1А', grade: 1, action: 'PROMOTE', newName: '2А', students: [] }],
      newClasses: [],
      totals: { promotedClasses: 1, promotedStudents: 0, graduatedClasses: 0, graduatedStudents: 0, keptClasses: 0 },
    })),
    apply: vi.fn(),
  },
}))
vi.mock('@ant-design/charts', () => ({ Area: () => null, Column: () => null, Pie: () => null }))

import GroupsPage from './GroupsPage'
import { schoolYearApi } from '../api/schoolYearApi'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'

vi.setConfig({ testTimeout: 30_000 })
configure({ asyncUtilTimeout: 10_000 })

// Таблица классов есть только в настольной вёрстке.
beforeAll(() => {
  window.matchMedia = ((query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    return {
      matches: min ? Number(min[1]) <= 1600 : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }
  }) as typeof window.matchMedia
})

const asUser = (role: string, kindergartenId: string | null) =>
  useAuthStore.setState({
    user: { id: 'u1', fullName: 'Тест', email: 't@x.tj', role, kindergartenId, features: ['groups'] } as never,
    token: 'tok',
  })

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/admin/groups']}>
      <AntdApp>
        <GroupsPage />
      </AntdApp>
    </MemoryRouter>,
  )

describe('Классы: кнопка «Новый учебный год»', () => {
  beforeEach(() => {
    vi.mocked(schoolYearApi.preview).mockClear()
    useDataStore.setState({
      groups: [{ id: 'g1', name: '1А', ageRange: '', monthlyFee: 0, fixedMonthlyExpense: 0, color: '#0D7A7C', createdAt: '2026-09-01' }],
      children: [],
    })
  })

  it('администратор школы видит кнопку; по нажатию открывается просмотр перевода', async () => {
    asUser('admin', 'k1')
    renderPage()
    const btn = await screen.findByRole('button', { name: /Новый учебный год/ })
    expect(schoolYearApi.preview).not.toHaveBeenCalled() // пока не нажали — ничего не запрашивается
    fireEvent.click(btn)
    expect(await screen.findByText('Перевод на новый учебный год')).toBeInTheDocument()
    expect(schoolYearApi.preview).toHaveBeenCalledWith({ lastGrade: 11, createFirstGrade: true, repeatStudentIds: [], changes: [] })
  })

  it('учитель кнопки не видит', async () => {
    asUser('TEACHER', 'k1')
    renderPage()
    await screen.findByRole('button', { name: /Новый класс/ })
    expect(screen.queryByRole('button', { name: /Новый учебный год/ })).not.toBeInTheDocument()
  })

  it('глобальный владелец платформы (без школы) кнопки не видит: у него нет своих классов', async () => {
    asUser('SUPER_ADMIN', null)
    renderPage()
    await screen.findByRole('button', { name: /Новый класс/ })
    expect(screen.queryByRole('button', { name: /Новый учебный год/ })).not.toBeInTheDocument()
  })
})
