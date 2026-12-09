import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, configure } from '@testing-library/react'
import { App as AntdApp } from 'antd'

vi.mock('../api/accessApi', () => ({
  accessApi: {
    changeEmail: vi.fn(),
    emailChangeStatus: vi.fn(),
    resendEmailChange: vi.fn(),
    changePassword: vi.fn(),
    reset: vi.fn(),
  },
}))

import { accessApi } from '../api/accessApi'
import { useAuthStore } from '../store/authStore'
import ChangeEmailForm from './ChangeEmailForm'

vi.setConfig({ testTimeout: 20_000 })
configure({ asyncUtilTimeout: 8_000 })

const api = vi.mocked(accessApi)

const inAnHour = new Date(Date.now() + 3_600_000).toISOString()
const sent = (resendAfter = 60) =>
  ({ sent: true, pendingEmail: 'new@school.tj', expiresAt: inAnHour, resendAfter }) as never
const pending = (resendAfter = 0) => ({ pendingEmail: 'new@school.tj', expiresAt: inAnHour, resendAfter })

function renderForm() {
  return render(
    <AntdApp>
      <ChangeEmailForm />
    </AntdApp>,
  )
}

function fill(email: string, password: string) {
  fireEvent.change(screen.getByPlaceholderText('new@example.com'), { target: { value: email } })
  fireEvent.change(document.querySelector('input[autocomplete="current-password"]')!, { target: { value: password } })
}

const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Сменить email' }))
const resendButton = () => screen.getByRole('button', { name: /Отправить письмо ещё раз/ })

describe('ChangeEmailForm — смена своего логина с подтверждением письмом', () => {
  beforeEach(() => {
    api.changeEmail.mockReset()
    api.resendEmailChange.mockReset()
    api.emailChangeStatus.mockReset().mockResolvedValue({ email: 'old@school.tj', pending: null })
    useAuthStore.setState({
      user: { id: 'u1', fullName: 'Учитель', email: 'old@school.tj', role: 'TEACHER', kindergartenId: 'k1' } as never,
      token: 'old-access',
    })
  })

  it('показывает, под каким email человек входит сейчас; кнопки повтора нет, пока нечего подтверждать', async () => {
    renderForm()

    expect(screen.getByText('old@school.tj')).toBeInTheDocument()
    await waitFor(() => expect(api.emailChangeStatus).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: /Отправить письмо ещё раз/ })).not.toBeInTheDocument()
  })

  it('некорректный адрес и пустой пароль: ошибки, запрос не уходит', async () => {
    renderForm()

    fill('не-почта', '')
    submit()

    expect(await screen.findByText('Некорректный email')).toBeInTheDocument()
    expect(await screen.findByText('Введите текущий пароль')).toBeInTheDocument()
    expect(api.changeEmail).not.toHaveBeenCalled()
  })

  it('успех: уходят новый email и пароль; почта НЕ меняется до подтверждения, рядом появляется кнопка повтора с паузой', async () => {
    api.changeEmail.mockResolvedValue(sent())
    renderForm()

    fill('New@School.tj', 'old-password-1')
    submit()

    expect(await screen.findByText('Подтвердите новую почту')).toBeInTheDocument()
    expect(api.changeEmail).toHaveBeenCalledWith({ currentPassword: 'old-password-1', newEmail: 'New@School.tj' })
    // логин и сессия остаются прежними
    expect(useAuthStore.getState().user?.email).toBe('old@school.tj')
    expect(useAuthStore.getState().token).toBe('old-access')
    // адрес, на который ушло письмо, и пауза перед повтором
    expect(screen.getByText(/Мы отправили письмо на new@school\.tj/)).toBeInTheDocument()
    expect(resendButton()).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent(/Письмо отправлено\. Подождите (60|59) сек\. перед повтором\./)
  })

  it('письмо не ушло (почта не настроена): предупреждение, кнопка «ещё раз» доступна сразу', async () => {
    api.changeEmail.mockResolvedValue({ ...sent(0), sent: false, reason: 'NOT_CONFIGURED' } as never)
    renderForm()

    fill('new@school.tj', 'old-password-1')
    submit()

    expect(await screen.findByText(/почта на сервере не настроена/)).toBeInTheDocument()
    expect(resendButton()).toBeEnabled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('сервер отказал (email занят): сообщение показано, сессия не тронута, кнопки повтора нет', async () => {
    api.changeEmail.mockRejectedValue({ response: { status: 409, data: { message: 'Этот email уже занят' } } })
    renderForm()

    fill('taken@school.tj', 'old-password-1')
    submit()

    expect(await screen.findByText('Этот email уже занят')).toBeInTheDocument()
    expect(useAuthStore.getState().user?.email).toBe('old@school.tj')
    expect(screen.queryByRole('button', { name: /Отправить письмо ещё раз/ })).not.toBeInTheDocument()
  })

  it('после перезагрузки страницы кнопка видна: заявка берётся с сервера, пауза продолжается', async () => {
    api.emailChangeStatus.mockResolvedValue({ email: 'old@school.tj', pending: pending(30) })
    renderForm()

    expect(await screen.findByText('Подтвердите новую почту')).toBeInTheDocument()
    expect(resendButton()).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent(/Подождите (30|29) сек\./)
  })

  it('пауза прошла: кнопка доступна, подсказки про ожидание нет', async () => {
    api.emailChangeStatus.mockResolvedValue({ email: 'old@school.tj', pending: pending(0) })
    renderForm()

    await screen.findByText('Подтвердите новую почту')
    expect(resendButton()).toBeEnabled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('«Отправить письмо ещё раз»: запрос без параметров, сообщение об успехе и новая пауза', async () => {
    api.emailChangeStatus.mockResolvedValue({ email: 'old@school.tj', pending: pending(0) })
    api.resendEmailChange.mockResolvedValue(sent())
    renderForm()
    await screen.findByText('Подтвердите новую почту')

    fireEvent.click(resendButton())

    expect(await screen.findByText(/Письмо отправлено ещё раз/)).toBeInTheDocument()
    expect(api.resendEmailChange).toHaveBeenCalledTimes(1)
    expect(api.resendEmailChange).toHaveBeenCalledWith()
    await waitFor(() => expect(resendButton()).toBeDisabled())
    expect(screen.getByRole('status')).toHaveTextContent(/Подождите (60|59) сек\./)
  })

  it('слишком рано (429): без ошибки, пауза берётся из ответа сервера', async () => {
    api.emailChangeStatus.mockResolvedValue({ email: 'old@school.tj', pending: pending(0) })
    api.resendEmailChange.mockRejectedValue({
      response: { status: 429, data: { message: 'Письмо уже отправлено. Подождите 42 сек. перед повтором.', retryAfter: 42 } },
    })
    renderForm()
    await screen.findByText('Подтвердите новую почту')

    fireEvent.click(resendButton())

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Подождите (42|41) сек\./))
    expect(resendButton()).toBeDisabled()
    expect(screen.queryByText(/Не удалось отправить письмо ещё раз/)).not.toBeInTheDocument()
  })

  it('повтор не удался (заявки уже нет): сообщение сервера и свежее состояние', async () => {
    api.emailChangeStatus.mockResolvedValueOnce({ email: 'old@school.tj', pending: pending(0) })
    api.resendEmailChange.mockRejectedValue({ response: { status: 400, data: { message: 'Нет смены почты, которую нужно подтвердить. Укажите новый email.' } } })
    renderForm()
    await screen.findByText('Подтвердите новую почту')
    api.emailChangeStatus.mockResolvedValue({ email: 'old@school.tj', pending: null })

    fireEvent.click(resendButton())

    expect(await screen.findByText(/Нет смены почты/)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Подтвердите новую почту')).not.toBeInTheDocument())
  })

  it('почту подтвердили в другом окне: форма подхватывает новый логин', async () => {
    api.emailChangeStatus.mockResolvedValue({ email: 'new@school.tj', pending: null })
    renderForm()

    await waitFor(() => expect(useAuthStore.getState().user?.email).toBe('new@school.tj'))
    expect(await screen.findByText('new@school.tj')).toBeInTheDocument()
  })

  it('не удалось получить состояние с сервера: форма всё равно работает', async () => {
    api.emailChangeStatus.mockRejectedValue(new Error('network'))
    renderForm()

    fill('bad', '')
    submit()

    expect(await screen.findByText('Некорректный email')).toBeInTheDocument()
  })
})
