import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, within, configure } from '@testing-library/react'

const http = vi.hoisted(() => ({
  get: vi.fn(async () => ({ data: [] })),
  post: vi.fn(async () => ({ data: {} })),
  patch: vi.fn(async () => ({ data: {} })),
  delete: vi.fn(async () => ({ data: {} })),
}))
vi.mock('../api', () => ({ http }))
vi.mock('../api/schoolApi', () => ({
  studentsBulkApi: { remove: vi.fn() },
  studentAccountApi: { get: vi.fn(), issue: vi.fn(), classLinks: vi.fn() },
}))
vi.mock('../api/accessApi', () => ({ accessApi: {} }))
vi.mock('../api/parentAccessApi', () => ({ parentAccessApi: { status: vi.fn(), give: vi.fn(), newPassword: vi.fn() } }))

import { App as AntdApp } from 'antd'
import ChildrenPage from './ChildrenPage'
import { parentAccessApi } from '../api/parentAccessApi'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'
import type { Child, Group, Role } from '../types'

vi.setConfig({ testTimeout: 30_000 })
configure({ asyncUtilTimeout: 10_000 })

beforeEach(() => {
  window.matchMedia = ((query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    return {
      matches: min ? Number(min[1]) <= 1600 : false,
      media: query, onchange: null,
      addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    }
  }) as typeof window.matchMedia
})

const group = (id: string, name: string): Group => ({
  id, name, ageRange: '', monthlyFee: 0, fixedMonthlyExpense: 0, color: '#3B8FBF', createdAt: '2026-01-01',
})
const kid: Child = {
  id: 's1', firstName: 'Али', lastName: 'Рахимов', birthDate: '2015-01-01', gender: 'male', groupId: 'g5', createdAt: '2026-01-01',
  motherName: 'Дилафруз', motherPhone: '+992 92 123 45 67', fatherName: 'Рустам', fatherPhone: '+992 93 765 43 21',
}

const signIn = (role: Role) =>
  useAuthStore.setState({ user: { id: 'u1', fullName: 'Тест', email: 't@x.tj', role, kindergartenId: 'k1' } as never, token: 'tok' })

const renderPage = () => render(<AntdApp><ChildrenPage /></AntdApp>)
const openEdit = async () => fireEvent.click((await screen.findAllByRole('button', { name: 'edit' }))[0])

describe('Ученики: «Дать доступ» в карточке ученика рядом с номерами мамы и папы', () => {
  beforeEach(() => {
    useDataStore.setState({ groups: [group('g5', '5А')], children: [kid] })
    vi.mocked(parentAccessApi.status).mockReset().mockImplementation(async (studentId: string) => ({
      studentId, configured: false,
      items: (['MOTHER', 'FATHER'] as const).map((relation) => ({
        relation, name: null, phone: relation === 'MOTHER' ? '+992921234567' : '+992937654321', rawPhone: null,
        hasAccount: false, linked: false, account: null, loggedIn: false, last: null, retryAfter: 0, dailyLimitReached: false,
      })),
    }))
  })

  it.each<Role>(['admin', 'SUPER_ADMIN', 'TEACHER'])('%s: в карточке две кнопки — маме и папе', async (role) => {
    signIn(role)
    renderPage()
    await openEdit()

    const mother = await screen.findByTestId('parent-access-MOTHER')
    const father = await screen.findByTestId('parent-access-FATHER')
    expect(within(mother).getByRole('button', { name: /Дать доступ/ })).toBeEnabled()
    expect(within(father).getByRole('button', { name: /Дать доступ/ })).toBeEnabled()
    expect(parentAccessApi.status).toHaveBeenCalledWith('s1')
  })

  it('номер изменён в поле, но не сохранён — кнопка выключена', async () => {
    signIn('admin')
    renderPage()
    await openEdit()
    const mother = await screen.findByTestId('parent-access-MOTHER')
    expect(await within(mother).findByRole('button', { name: /Дать доступ/ })).toBeEnabled()

    const phone = screen.getAllByPlaceholderText('+992 XX XXX XX XX')[0]
    fireEvent.change(phone, { target: { value: '+992 90 000 00 00' } })
    expect(await within(mother).findByText('Сохраните карточку: SMS уходит на сохранённый номер')).toBeInTheDocument()
    expect(within(mother).getByRole('button', { name: /Дать доступ/ })).toBeDisabled()
  })

  it('новый ученик ещё не сохранён — кнопок доступа нет', async () => {
    signIn('admin')
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /Добавить ученика/ }))
    await screen.findByText('Новый ученик')
    expect(screen.queryByTestId('parent-access-MOTHER')).not.toBeInTheDocument()
    expect(parentAccessApi.status).not.toHaveBeenCalled()
  })
})
