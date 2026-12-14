import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, configure } from '@testing-library/react'
import { App as AntdApp } from 'antd'

vi.mock('../api/parentAccessApi', () => ({ parentAccessApi: { status: vi.fn(), give: vi.fn() } }))

import { parentAccessApi, type ParentAccessItem, type ParentAccessStatus } from '../api/parentAccessApi'
import ParentAccessControl from './ParentAccessControl'

vi.setConfig({ testTimeout: 25_000 })
configure({ asyncUtilTimeout: 10_000 })

const item = (patch: Partial<ParentAccessItem> = {}): ParentAccessItem => ({
  relation: 'MOTHER', name: 'Дилафруз', phone: '+992921234567', rawPhone: null,
  hasAccount: false, loggedIn: false, last: null, retryAfter: 0, dailyLimitReached: false, ...patch,
})
const status = (mother: ParentAccessItem): ParentAccessStatus => ({
  studentId: 'st1', configured: true, items: [mother, item({ relation: 'FATHER', phone: '+992937654321' })],
})

function renderControl(props: { savedPhone?: string | null; typedPhone?: string | null } = {}) {
  const saved = props.savedPhone === undefined ? '+992 92 123 45 67' : props.savedPhone
  return render(
    <AntdApp>
      <ParentAccessControl studentId="st1" relation="MOTHER" savedPhone={saved} typedPhone={props.typedPhone === undefined ? saved : props.typedPhone} />
    </AntdApp>,
  )
}

const giveButton = () => screen.findByRole('button', { name: /Дать доступ|Отправить новый пароль/ })

describe('ParentAccessControl — «Дать доступ» рядом с номером родителя', () => {
  beforeEach(() => {
    vi.mocked(parentAccessApi.status).mockReset().mockResolvedValue(status(item()))
    vi.mocked(parentAccessApi.give).mockReset()
  })

  it('до первого нажатия: «Дать доступ» и «Доступ ещё не выдавался»', async () => {
    renderControl()
    expect(await giveButton()).toHaveTextContent('Дать доступ')
    expect(await screen.findByText('Доступ ещё не выдавался')).toBeInTheDocument()
    expect(parentAccessApi.status).toHaveBeenCalledWith('st1')
  })

  it('нажатие + подтверждение: сервер получает только «мама» (номер и пароль не передаются), успех виден', async () => {
    vi.mocked(parentAccessApi.give).mockResolvedValue({ sent: true, relation: 'MOTHER', phone: '+992921234567', at: new Date().toISOString(), created: true })
    renderControl()
    fireEvent.click(await giveButton())
    expect(await screen.findByText(/Система сама создаст пароль/)).toBeInTheDocument()
    expect(screen.getByText(/Вы пароль не увидите/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))

    await waitFor(() => expect(parentAccessApi.give).toHaveBeenCalledTimes(1))
    expect(parentAccessApi.give).toHaveBeenCalledWith('st1', 'MOTHER')
    expect(await screen.findByText('SMS отправлено на +992921234567')).toBeInTheDocument()
    // после отправки состояние перечитывается
    await waitFor(() => expect(parentAccessApi.status).toHaveBeenCalledTimes(2))
  })

  it('SMS не подключены: понятная причина, пароль не менялся', async () => {
    vi.mocked(parentAccessApi.give).mockResolvedValue({
      sent: false, relation: 'MOTHER', phone: '+992921234567', at: new Date().toISOString(), reason: 'NOT_CONFIGURED',
      message: 'SMS пока не подключены. Пароль родителя не менялся.',
    })
    renderControl()
    fireEvent.click(await giveButton())
    fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }))
    expect(await screen.findByText('SMS пока не подключены. Пароль родителя не менялся.')).toBeInTheDocument()
  })

  it('последний итог в подписи: «SMS отправлено 11.12 14:20 · родитель ещё не входил · Отправил(а): …»; кнопка — «Отправить новый пароль»', async () => {
    vi.mocked(parentAccessApi.status).mockResolvedValue(
      status(item({ hasAccount: true, last: { at: new Date(2026, 11, 11, 14, 20).toISOString(), ok: true, reason: null, by: 'Учитель Петрова' } })),
    )
    renderControl()
    expect(await screen.findByText('SMS отправлено 11.12 14:20 · родитель ещё не входил · Отправил(а): Учитель Петрова')).toBeInTheDocument()
    expect(await giveButton()).toHaveTextContent('Отправить новый пароль')
  })

  it('родитель уже входил — это видно', async () => {
    vi.mocked(parentAccessApi.status).mockResolvedValue(
      status(item({ hasAccount: true, loggedIn: true, last: { at: new Date(2026, 11, 11, 9, 5).toISOString(), ok: true, reason: null, by: null } })),
    )
    renderControl()
    expect(await screen.findByText('SMS отправлено 11.12 09:05 · родитель вошёл')).toBeInTheDocument()
  })

  it('прошлое нажатие не удалось: «Не отправлено: …»', async () => {
    vi.mocked(parentAccessApi.status).mockResolvedValue(
      status(item({ last: { at: new Date(2026, 11, 11, 14, 20).toISOString(), ok: false, reason: 'NOT_CONFIGURED', by: 'Директор' } })),
    )
    renderControl()
    expect(await screen.findByText('Не отправлено: SMS пока не подключены. Пароль родителя не менялся.')).toBeInTheDocument()
    expect((await giveButton())).not.toBeDisabled() // повторить можно сразу
  })

  it('пауза после отправки: кнопка выключена, видно «Повтор через N с»', async () => {
    vi.mocked(parentAccessApi.status).mockResolvedValue(status(item({ retryAfter: 42, hasAccount: true })))
    renderControl()
    expect(await screen.findByText(/Повтор через \d+ с/)).toBeInTheDocument()
    expect(await giveButton()).toBeDisabled()
  })

  it('429 от сервера: показываем ожидание и выключаем кнопку', async () => {
    vi.mocked(parentAccessApi.give).mockRejectedValue({ response: { status: 429, data: { code: 'SMS_TOO_SOON', retryAfter: 30, message: 'x' } } })
    renderControl()
    fireEvent.click(await giveButton())
    fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }))
    expect(await screen.findByText('SMS на этот номер уже отправлялось. Подождите 30 с.')).toBeInTheDocument()
  })

  it('суточный лимит: кнопка выключена, причина видна', async () => {
    vi.mocked(parentAccessApi.status).mockResolvedValue(status(item({ dailyLimitReached: true, retryAfter: 7200 })))
    renderControl()
    expect(await screen.findByText('На сегодня лимит SMS на этот номер исчерпан')).toBeInTheDocument()
    expect(await giveButton()).toBeDisabled()
  })

  it('номер в поле изменён и не сохранён — кнопка выключена: SMS уйдёт на сохранённый номер', async () => {
    renderControl({ typedPhone: '+992 93 000 00 00' })
    expect(await screen.findByText('Сохраните карточку: SMS уходит на сохранённый номер')).toBeInTheDocument()
    expect(await giveButton()).toBeDisabled()
  })

  it('нет номера или он неверный — выключено с подсказкой', async () => {
    vi.mocked(parentAccessApi.status).mockResolvedValue(status(item({ phone: null })))
    const { unmount } = renderControl({ savedPhone: '', typedPhone: '' })
    expect(await screen.findByText('Укажите номер и сохраните карточку, чтобы дать доступ')).toBeInTheDocument()
    expect(await giveButton()).toBeDisabled()
    unmount()

    vi.mocked(parentAccessApi.status).mockResolvedValue(status(item({ phone: null, rawPhone: '12345678' })))
    renderControl({ savedPhone: '12345678', typedPhone: '12345678' })
    expect(await screen.findByText(/Номер указан неверно/)).toBeInTheDocument()
    expect(await giveButton()).toBeDisabled()
  })

  it('повторная выдача предупреждает, что прежний пароль перестанет работать', async () => {
    vi.mocked(parentAccessApi.status).mockResolvedValue(status(item({ hasAccount: true })))
    renderControl()
    fireEvent.click(await giveButton())
    expect(await screen.findByText(/Прежний пароль перестанет работать/)).toBeInTheDocument()
  })

  it('на экране нет полей пароля и самого пароля', async () => {
    renderControl()
    await giveButton()
    expect(document.querySelectorAll('input')).toHaveLength(0)
  })
})
