import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App as AntdApp } from 'antd'
import dayjs from 'dayjs'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('../api', () => ({ http }))
vi.mock('@ant-design/charts', () => ({ Area: () => null, Column: () => null, Pie: () => null }))

import GroupsPage from './GroupsPage'
import GroupDetailPage from './GroupDetailPage'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'
import type { Group } from '../types'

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

const group = (id: string, name: string): Group => ({
  id,
  name,
  ageRange: '',
  monthlyFee: 0,
  fixedMonthlyExpense: 0,
  color: '#0D7A7C',
  createdAt: '2026-09-01',
})

const month = dayjs().format('YYYY-MM')
const monthParams = {
  from: `${month}-01`,
  to: dayjs(`${month}-01`).endOf('month').format('YYYY-MM-DD'),
}

const answerSummary = (days: unknown[]) =>
  http.get.mockImplementation(async (url: string) => ({
    data: url === '/v1/attendance/summary' ? days : [],
  }))

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AntdApp>
        <Routes>
          <Route path="/admin/groups" element={<GroupsPage />} />
          <Route path="/admin/groups/:id" element={<GroupDetailPage />} />
        </Routes>
      </AntdApp>
    </MemoryRouter>,
  )

describe('Посещаемость на страницах классов', () => {
  beforeEach(() => {
    http.get.mockReset()
    useAuthStore.setState({
      user: {
        id: 'u1',
        fullName: 'Тест',
        email: 't@x.tj',
        role: 'SUPER_ADMIN',
        kindergartenId: 'k1',
        features: ['groups', 'attendance'],
      } as never,
      token: 'tok',
    })
    useDataStore.setState({ groups: [group('g1', '1А'), group('g2', '1Б')], children: [] })
  })

  it('список классов: доля за месяц из отметок сервера, без отметок — прочерк', async () => {
    answerSummary([
      { groupId: 'g1', date: `${month}-01`, present: 9, total: 10 },
      { groupId: 'g1', date: `${month}-02`, present: 6, total: 10 },
    ])
    renderAt('/admin/groups')
    expect(await screen.findByText('75%')).toBeInTheDocument()
    expect(screen.queryByText('0%')).not.toBeInTheDocument()
    expect(http.get).toHaveBeenCalledWith('/v1/attendance/summary', {
      params: { ...monthParams, groupId: undefined },
    })
  }, 20000)

  it('страница класса: доля за месяц только этого класса', async () => {
    answerSummary([{ groupId: 'g1', date: `${month}-01`, present: 19, total: 20 }])
    renderAt('/admin/groups/g1')
    expect(await screen.findByText('95%')).toBeInTheDocument()
    expect(http.get).toHaveBeenCalledWith('/v1/attendance/summary', {
      params: { ...monthParams, groupId: 'g1' },
    })
  }, 20000)

  it('страница класса без отметок: прочерк, а не 0%', async () => {
    answerSummary([])
    renderAt('/admin/groups/g1')
    await waitFor(() => expect(http.get).toHaveBeenCalled())
    expect(screen.getAllByText('Посещаемость').length).toBeGreaterThan(0)
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.queryByText('0%')).not.toBeInTheDocument()
  }, 20000)
})
