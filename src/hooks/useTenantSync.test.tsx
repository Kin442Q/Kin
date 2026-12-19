import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, renderHook, screen, waitFor } from '@testing-library/react'

import { useTenantStatus, useTenantSync } from './useTenantSync'
import TeacherNoAccess, { useTeacherWithoutClasses } from '../components/TeacherNoAccess'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'
import { http } from '../api'

const teacher = { id: 't1', fullName: 'Учитель', role: 'TEACHER', kindergartenId: 'k1' } as never
const group = (id: string, name: string) => ({
  id, name, ageRange: '', capacity: 30, monthlyFee: 0, fixedMonthlyExpense: 0, color: '#000', isActive: true, createdAt: '2026-01-01',
})
const oldList = [group('g1', '1А'), group('g2', '11Б')] as never

describe('список классов учителя', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAuthStore.setState({ user: teacher, token: 't' })
    useDataStore.setState({ groups: oldList, children: [] })
    useTenantStatus.setState({ groupsFor: null })
  })

  it('заменяет сохранённый список ответом сервера, даже если ученики не загрузились', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(http, 'get').mockImplementation(async (url: string) => {
      if (url === '/v1/groups') return { data: [group('g2', '11Б')] } as never
      throw new Error('нет доступа')
    })
    renderHook(() => useTenantSync())
    await waitFor(() => expect(useDataStore.getState().groups.map((g) => g.name)).toEqual(['11Б']))
    expect(useTenantStatus.getState().groupsFor).toBe('t1')
  })

  it('не подставляет ответ, если пока ждали, вошли под другим аккаунтом', async () => {
    let release!: () => void
    const wait = new Promise<void>((r) => (release = r))
    vi.spyOn(http, 'get').mockImplementation(async () => {
      await wait
      return { data: [] } as never
    })
    renderHook(() => useTenantSync())
    useAuthStore.setState({ user: { id: 'director', role: 'admin', kindergartenId: 'k1' } as never })
    release()
    await new Promise((r) => setTimeout(r, 0))
    expect(useTenantStatus.getState().groupsFor).not.toBe('t1')
  })

  it('«доступ не открыт» — только учителю и только после ответа сервера', () => {
    useDataStore.setState({ groups: [] })
    const before = renderHook(() => useTeacherWithoutClasses())
    expect(before.result.current).toBe(false)

    useTenantStatus.setState({ groupsFor: 't1' })
    expect(renderHook(() => useTeacherWithoutClasses()).result.current).toBe(true)

    useAuthStore.setState({ user: { id: 't1', role: 'admin', kindergartenId: 'k1' } as never })
    expect(renderHook(() => useTeacherWithoutClasses()).result.current).toBe(false)
  })

  it('объясняет, чего не открыли и кого попросить', () => {
    render(<TeacherNoAccess missing="subjects" />)
    expect(screen.getByText('Вам пока не открыт ни один предмет')).toBeTruthy()
    expect(screen.getByText(/Доступ учителей/)).toBeTruthy()
  })
})
