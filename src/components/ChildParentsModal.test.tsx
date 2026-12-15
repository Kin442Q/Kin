import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within, configure } from '@testing-library/react'
import { App as AntdApp } from 'antd'

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}))
vi.mock('../api', () => ({ http }))
vi.mock('../api/parentAccessApi', () => ({ parentAccessApi: { status: vi.fn(), give: vi.fn(), newPassword: vi.fn() } }))
const refreshTenantData = vi.hoisted(() => vi.fn())
vi.mock('../hooks/useTenantSync', () => ({ refreshTenantData }))

import { parentAccessApi } from '../api/parentAccessApi'
import ChildParentsModal, { looksLikeTajikPhone } from './ChildParentsModal'
import type { Child } from '../types'

vi.setConfig({ testTimeout: 30_000 })
configure({ asyncUtilTimeout: 10_000 })

const kid: Child = {
  id: 's1', firstName: 'Али', lastName: 'Рахимов', birthDate: '2015-01-01', gender: 'male', groupId: 'g5', createdAt: '2026-01-01',
  motherName: 'Дилафруз', motherPhone: '+992 92 123 45 67', fatherName: 'Рустам', fatherPhone: '+992 93 765 43 21',
}

const parents = [
  { id: 'p1', fullName: 'Мама Али', email: 'parent-sms-mother-s1@parents.local', phone: '+992921234567', isActive: true },
  { id: 'p2', fullName: 'Qutbiddin Sheramardov', email: 'qutb@example.com', phone: '+992978120400', isActive: true },
]

const renderModal = (child: Child = kid) =>
  render(
    <AntdApp>
      <ChildParentsModal open onClose={() => {}} child={child} />
    </AntdApp>,
  )

beforeEach(() => {
  http.get.mockReset().mockResolvedValue({ data: [] })
  http.post.mockReset().mockResolvedValue({ data: {} })
  http.patch.mockReset().mockResolvedValue({ data: {} })
  http.delete.mockReset().mockResolvedValue({ data: {} })
  refreshTenantData.mockReset()
  vi.mocked(parentAccessApi.status).mockReset().mockImplementation(async (studentId: string) => ({
    studentId,
    configured: true,
    items: (['MOTHER', 'FATHER'] as const).map((relation) => ({
      relation, name: null, phone: relation === 'MOTHER' ? '+992921234567' : '+992937654321', rawPhone: null,
      hasAccount: false, linked: false, account: null, loggedIn: false, last: null, retryAfter: 0, dailyLimitReached: false,
    })),
  }))
})

describe('Окно «Родители ребёнка»: доступ по телефону, без email', () => {
  it('мама и папа с номерами из карточки и кнопкой «Дать доступ»; формы с email нет', async () => {
    renderModal()
    const mother = await screen.findByTestId('parent-slot-MOTHER')
    expect(within(mother).getByText('Дилафруз')).toBeInTheDocument()
    expect(within(mother).getByText('+992 92 123 45 67')).toBeInTheDocument()
    expect(await within(mother).findByRole('button', { name: 'Дать доступ: Мама' })).toBeInTheDocument()
    const father = screen.getByTestId('parent-slot-FATHER')
    expect(within(father).getByText('+992 93 765 43 21')).toBeInTheDocument()
    expect(await within(father).findByRole('button', { name: 'Дать доступ: Папа' })).toBeInTheDocument()

    expect(screen.getByText('Доступ родителям выдаётся по телефону')).toBeInTheDocument()
    // старая форма «по email» и письмо со ссылкой исчезли
    expect(screen.queryByText('Добавить родителя')).toBeNull()
    expect(screen.queryByText('Создать и привязать')).toBeNull()
    expect(screen.queryByLabelText('Отправить ссылку для пароля')).toBeNull()
    expect(http.post).not.toHaveBeenCalled()
  })

  it('нажатие «Дать доступ» отправляет SMS через ручку SMS-доступа, а не письмо', async () => {
    vi.mocked(parentAccessApi.give).mockResolvedValue({
      sent: true, relation: 'MOTHER', phone: '+992921234567', at: new Date().toISOString(), outcome: 'CREATED',
      account: { phone: '+992921234567', children: ['Али Рахимов'], hiddenChildren: 0 },
    })
    renderModal()
    const mother = await screen.findByTestId('parent-slot-MOTHER')
    fireEvent.click(await within(mother).findByRole('button', { name: 'Дать доступ: Мама' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }))
    await waitFor(() => expect(parentAccessApi.give).toHaveBeenCalledWith('s1', 'MOTHER'))
    // список аккаунтов перечитывается после выдачи доступа
    await waitFor(() => expect(http.get.mock.calls.length).toBeGreaterThanOrEqual(2))
    expect(http.post).not.toHaveBeenCalled()
  })

  it('номера папы нет: «Указать номер папы» сохраняет его в карточку, и появляется «Дать доступ»', async () => {
    renderModal({ ...kid, fatherName: undefined, fatherPhone: undefined })
    const father = await screen.findByTestId('parent-slot-FATHER')
    expect(within(father).getByText('Номер не указан')).toBeInTheDocument()
    expect(within(father).queryByRole('button', { name: /Дать доступ/ })).toBeNull()

    fireEvent.click(within(father).getByRole('button', { name: /Указать номер папы/ }))
    fireEvent.change(await within(father).findByPlaceholderText('+992 XX XXX XX XX'), { target: { value: '+992 93 765 43 21' } })
    fireEvent.click(within(father).getByRole('button', { name: /Сохранить номер/ }))

    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    expect(http.patch).toHaveBeenCalledWith('/v1/students/s1', { fatherName: undefined, fatherPhone: '+992 93 765 43 21' })
    expect(refreshTenantData).toHaveBeenCalled()
    expect(await within(screen.getByTestId('parent-slot-FATHER')).findByRole('button', { name: 'Дать доступ: Папа' })).toBeInTheDocument()
  })

  it('вместо номера заготовка «+992 »: не сохраняется, видно что не так', async () => {
    renderModal({ ...kid, motherName: undefined, motherPhone: undefined })
    const mother = await screen.findByTestId('parent-slot-MOTHER')
    fireEvent.click(within(mother).getByRole('button', { name: /Указать номер мамы/ }))
    fireEvent.click(await within(mother).findByRole('button', { name: /Сохранить номер/ }))
    expect(await screen.findByText('Номер указан неверно: нужен номер Таджикистана вида +992 XX XXX XX XX')).toBeInTheDocument()
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('список аккаунтов: номер для входа, настоящая почта старого аккаунта; служебная .local не показывается', async () => {
    http.get.mockResolvedValue({ data: parents })
    renderModal()
    expect(await screen.findByText('Мама Али')).toBeInTheDocument()
    expect(screen.getByText('+992921234567')).toBeInTheDocument()
    expect(screen.getByText('qutb@example.com')).toBeInTheDocument()
    expect(screen.queryByText(/parents\.local/)).toBeNull()
  })

  it('«Отвязать» убирает аккаунт у ребёнка и перечитывает список', async () => {
    http.get.mockResolvedValue({ data: parents })
    renderModal()
    await screen.findByText('Мама Али')
    fireEvent.click(screen.getAllByRole('button', { name: 'Отвязать' })[0])
    const confirm = await screen.findAllByRole('button', { name: 'Отвязать' })
    fireEvent.click(confirm[confirm.length - 1])
    await waitFor(() => expect(http.delete).toHaveBeenCalledWith('/v1/students/s1/parents/p1'))
  })
})

describe('looksLikeTajikPhone', () => {
  it.each([
    ['+992 92 123 45 67', true],
    ['921234567', true],
    ['0921234567', true],
    ['992921234567', true],
    ['00992921234567', true],
    ['+992 ', false],
    ['', false],
    ['12345', false],
    ['+7 912 345 67 89', false],
  ])('%s → %s', (raw, expected) => {
    expect(looksLikeTajikPhone(raw)).toBe(expected)
  })
})
