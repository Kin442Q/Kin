import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App as AntdApp } from 'antd'

vi.mock('../api/accessApi', () => ({
  accessApi: { inspectEmailChange: vi.fn(), confirmEmailChange: vi.fn() },
}))

import { accessApi } from '../api/accessApi'
import { useAuthStore } from '../store/authStore'
import ConfirmEmailPage from './ConfirmEmailPage'

const api = vi.mocked(accessApi)

function renderPage(url = '/confirm-email?token=tok123') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <AntdApp>
        <Routes>
          <Route path="/confirm-email" element={<ConfirmEmailPage />} />
          <Route path="/login" element={<div>СТРАНИЦА ВХОДА</div>} />
          <Route path="/" element={<div>ПРИЛОЖЕНИЕ</div>} />
        </Routes>
      </AntdApp>
    </MemoryRouter>,
  )
}

const valid = () => ({ valid: true, email: 'ne***@school.tj', expiresAt: '2030-01-01T00:00:00Z' }) as never

describe('ConfirmEmailPage — ссылка «Подтвердите новую почту»', () => {
  beforeEach(() => {
    api.inspectEmailChange.mockReset()
    api.confirmEmailChange.mockReset()
    useAuthStore.setState({ user: null, token: null })
  })

  it('без токена в адресе: объяснение, запрос не делается', () => {
    renderPage('/confirm-email')

    expect(screen.getByText(/нет ссылки для подтверждения почты/i)).toBeInTheDocument()
    expect(api.inspectEmailChange).not.toHaveBeenCalled()
  })

  it('живая ссылка: показывает замаскированный адрес и кнопку; почта не меняется, пока не нажали', async () => {
    api.inspectEmailChange.mockResolvedValue(valid())
    renderPage()

    expect(await screen.findByText('ne***@school.tj')).toBeInTheDocument()
    expect(api.inspectEmailChange).toHaveBeenCalledWith('tok123')
    expect(screen.getByRole('button', { name: 'Подтвердить почту' })).toBeInTheDocument()
    expect(api.confirmEmailChange).not.toHaveBeenCalled()
  })

  it('нажали «Подтвердить»: уходит токен, страница сообщает новый адрес, дальше — вход', async () => {
    api.inspectEmailChange.mockResolvedValue(valid())
    api.confirmEmailChange.mockResolvedValue({ ok: true, email: 'new@school.tj' })
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить почту' }))

    expect(await screen.findByRole('heading', { name: 'Почта подтверждена' })).toBeInTheDocument()
    expect(api.confirmEmailChange).toHaveBeenCalledWith('tok123')
    expect(screen.getByText('new@school.tj')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
    expect(await screen.findByText('СТРАНИЦА ВХОДА')).toBeInTheDocument()
  })

  it('если человек уже вошёл, кнопка ведёт в приложение, а не на вход', async () => {
    useAuthStore.setState({ user: { id: 'u1' } as never, token: 'access' })
    api.inspectEmailChange.mockResolvedValue(valid())
    api.confirmEmailChange.mockResolvedValue({ ok: true, email: 'new@school.tj' })
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить почту' }))
    fireEvent.click(await screen.findByRole('button', { name: 'В приложение' }))

    expect(await screen.findByText('ПРИЛОЖЕНИЕ')).toBeInTheDocument()
  })

  it.each([
    ['EXPIRED', /Срок действия ссылки истёк/],
    ['USED', /уже использована/],
    ['INVALID', /недействительна/],
  ] as const)('мёртвая ссылка (%s): понятная причина, кнопки подтверждения нет', async (reason, text) => {
    api.inspectEmailChange.mockResolvedValue({ valid: false, reason })
    renderPage()

    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Ссылка не работает' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Подтвердить почту' })).not.toBeInTheDocument()
  })

  it('ошибка сети при проверке — то же, что недействительная ссылка', async () => {
    api.inspectEmailChange.mockRejectedValue(new Error('network'))
    renderPage()

    expect(await screen.findByText(/недействительна/)).toBeInTheDocument()
  })

  it('сервер отказал при подтверждении (адрес успели занять): сообщение, кнопка остаётся', async () => {
    api.inspectEmailChange.mockResolvedValue(valid())
    api.confirmEmailChange.mockRejectedValue({ response: { data: { message: 'Этот email уже занят' } } })
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить почту' }))

    expect(await screen.findByText('Этот email уже занят')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Подтвердить почту' })).toBeEnabled())
    expect(screen.queryByRole('heading', { name: 'Почта подтверждена' })).not.toBeInTheDocument()
  })
})
