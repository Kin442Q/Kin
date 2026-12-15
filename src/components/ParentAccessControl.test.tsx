import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, configure } from '@testing-library/react'
import { App as AntdApp } from 'antd'

vi.mock('../api/parentAccessApi', () => ({ parentAccessApi: { status: vi.fn(), give: vi.fn(), newPassword: vi.fn() } }))

import { parentAccessApi, type ParentAccessItem, type ParentAccessStatus, type ParentAccount } from '../api/parentAccessApi'
import ParentAccessControl from './ParentAccessControl'

vi.setConfig({ testTimeout: 25_000 })
configure({ asyncUtilTimeout: 10_000 })

const item = (patch: Partial<ParentAccessItem> = {}): ParentAccessItem => ({
  relation: 'MOTHER', name: 'Дилафруз', phone: '+992921234567', rawPhone: null,
  hasAccount: false, linked: false, account: null, loggedIn: false, last: null, retryAfter: 0, dailyLimitReached: false, ...patch,
})
const status = (mother: ParentAccessItem): ParentAccessStatus => ({
  studentId: 'st1', configured: true, items: [mother, item({ relation: 'FATHER', phone: '+992937654321' })],
})
const account = (patch: Partial<ParentAccount> = {}): ParentAccount => ({
  phone: '+992921234567', children: ['Али Рахимов', 'Зарина Рахимова'], hiddenChildren: 0, ...patch,
})
/** Аккаунт номера уже есть, этот ребёнок в нём ещё не числится. */
const otherKids = (patch: Partial<ParentAccessItem> = {}) =>
  item({ hasAccount: true, linked: false, account: account({ children: ['Зарина Рахимова'], hiddenChildren: 1 }), ...patch })
/** Этот ребёнок уже на аккаунте. */
const onAccount = (patch: Partial<ParentAccessItem> = {}) => item({ hasAccount: true, linked: true, account: account(), ...patch })

const ok = { sent: true, relation: 'MOTHER' as const, phone: '+992921234567', at: new Date().toISOString() }

function renderControl(props: { savedPhone?: string | null; typedPhone?: string | null } = {}) {
  const saved = props.savedPhone === undefined ? '+992 92 123 45 67' : props.savedPhone
  return render(
    <AntdApp>
      <ParentAccessControl studentId="st1" relation="MOTHER" savedPhone={saved} typedPhone={props.typedPhone === undefined ? saved : props.typedPhone} />
    </AntdApp>,
  )
}

const mainButton = () => screen.findByRole('button', { name: /Дать доступ|Выдать новый пароль/ })

describe('ParentAccessControl — доступ родителю рядом с номером', () => {
  beforeEach(() => {
    vi.mocked(parentAccessApi.status).mockReset().mockResolvedValue(status(item()))
    vi.mocked(parentAccessApi.give).mockReset()
    vi.mocked(parentAccessApi.newPassword).mockReset()
  })

  describe('аккаунта на номер ещё нет', () => {
    it('«Дать доступ» и «Доступ ещё не выдавался»', async () => {
      renderControl()
      expect(await mainButton()).toHaveTextContent('Дать доступ')
      expect(await screen.findByText('Доступ ещё не выдавался')).toBeInTheDocument()
      expect(parentAccessApi.status).toHaveBeenCalledWith('st1')
    })

    it('нажатие + подтверждение: сервер получает только «мама» (номер и пароль не передаются), успех виден', async () => {
      vi.mocked(parentAccessApi.give).mockResolvedValue({ ...ok, outcome: 'CREATED', account: account({ children: ['Али Рахимов'] }) })
      renderControl()
      fireEvent.click(await mainButton())
      expect(await screen.findByText('Отправить SMS с логином и паролем на +992921234567?')).toBeInTheDocument()
      expect(screen.getByText(/Система сама создаст пароль/)).toBeInTheDocument()
      expect(screen.getByText(/Вы пароль не увидите/)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))

      await waitFor(() => expect(parentAccessApi.give).toHaveBeenCalledTimes(1))
      expect(parentAccessApi.give).toHaveBeenCalledWith('st1', 'MOTHER')
      expect(parentAccessApi.newPassword).not.toHaveBeenCalled()
      expect(await screen.findByText('SMS отправлено на +992921234567')).toBeInTheDocument()
      // после отправки состояние перечитывается
      await waitFor(() => expect(parentAccessApi.status).toHaveBeenCalledTimes(2))
    })

    it('SMS не подключены: понятная причина, пароль не менялся', async () => {
      vi.mocked(parentAccessApi.give).mockResolvedValue({
        ...ok, sent: false, reason: 'NOT_CONFIGURED', message: 'SMS пока не подключены. Пароль родителя не менялся.',
      })
      renderControl()
      fireEvent.click(await mainButton())
      fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }))
      expect(await screen.findByText('SMS пока не подключены. Пароль родителя не менялся.')).toBeInTheDocument()
    })
  })

  describe('аккаунт номера уже есть, а этого ребёнка в нём нет', () => {
    beforeEach(() => {
      vi.mocked(parentAccessApi.status).mockResolvedValue(status(otherKids()))
    })

    it('видно, чей аккаунт и какие в нём дети (чужие классы — числом); кнопка по-прежнему «Дать доступ»', async () => {
      renderControl()
      expect(await screen.findByText('Аккаунт родителя на этот номер уже есть: +992921234567 (дети: Зарина Рахимова, ещё 1)')).toBeInTheDocument()
      expect(await mainButton()).toHaveTextContent('Дать доступ')
      expect(screen.queryByText('Доступ ещё не выдавался')).not.toBeInTheDocument()
    })

    it('вопрос честно говорит: ребёнок добавится к аккаунту, пароль не изменится; уходит «Дать доступ», а не смена пароля', async () => {
      vi.mocked(parentAccessApi.give).mockResolvedValue({ ...ok, outcome: 'LINKED', account: account() })
      renderControl()
      fireEvent.click(await mainButton())
      expect(await screen.findByText('Добавить ребёнка к аккаунту родителя?')).toBeInTheDocument()
      expect(screen.getByText(/Ребёнок добавится к нему, пароль не изменится/)).toBeInTheDocument()
      expect(screen.getByText(/SMS без пароля/)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))

      await waitFor(() => expect(parentAccessApi.give).toHaveBeenCalledWith('st1', 'MOTHER'))
      expect(parentAccessApi.newPassword).not.toHaveBeenCalled()
      expect(await screen.findByText('Ребёнок добавлен к существующему аккаунту. SMS без пароля отправлено на +992921234567')).toBeInTheDocument()
    })

    it('сервер ответил «доступ уже есть» (карточка устарела): понятное сообщение и подсказка про «Выдать новый пароль», ничего не ломается', async () => {
      vi.mocked(parentAccessApi.give).mockResolvedValue({
        ...ok, sent: false, outcome: 'ALREADY_HAS_ACCESS', account: account({ children: ['Али Рахимов'] }),
      })
      renderControl()
      fireEvent.click(await mainButton())
      fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }))
      expect(
        await screen.findByText('Доступ уже есть: аккаунт +992921234567 (дети: Али Рахимов). Чтобы выдать новый пароль, нажмите «Выдать новый пароль».'),
      ).toBeInTheDocument()
      expect(parentAccessApi.newPassword).not.toHaveBeenCalled()
    })

    it('SMS «ребёнок добавлен» не ушло — это видно как ошибка, а не как успех', async () => {
      vi.mocked(parentAccessApi.give).mockResolvedValue({ ...ok, sent: false, reason: 'REJECTED' })
      renderControl()
      fireEvent.click(await mainButton())
      fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }))
      expect(await screen.findByText('SMS-оператор не принял сообщение (проверьте номер). Пароль родителя не менялся.')).toBeInTheDocument()
    })
  })

  describe('ребёнок уже на аккаунте', () => {
    beforeEach(() => {
      vi.mocked(parentAccessApi.status).mockResolvedValue(status(onAccount()))
    })

    it('«Доступ уже есть: аккаунт +992… (дети: …)»; вместо «Дать доступ» — «Выдать новый пароль»', async () => {
      renderControl()
      expect(await screen.findByText('Доступ уже есть: аккаунт +992921234567 (дети: Али Рахимов, Зарина Рахимова)')).toBeInTheDocument()
      expect(await mainButton()).toHaveTextContent('Выдать новый пароль')
      expect(screen.queryByRole('button', { name: /Дать доступ/ })).not.toBeInTheDocument()
    })

    it('«Выдать новый пароль» предупреждает, что прежний перестанет работать, и вызывает именно смену пароля', async () => {
      vi.mocked(parentAccessApi.newPassword).mockResolvedValue({ ...ok, outcome: 'PASSWORD_RESET', account: account() })
      renderControl()
      fireEvent.click(await mainButton())
      expect(await screen.findByText('Отправить SMS с новым паролем на +992921234567?')).toBeInTheDocument()
      expect(screen.getByText(/Прежний пароль перестанет работать/)).toBeInTheDocument()
      expect(screen.getByText(/вы его не увидите/)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))

      await waitFor(() => expect(parentAccessApi.newPassword).toHaveBeenCalledWith('st1', 'MOTHER'))
      expect(parentAccessApi.give).not.toHaveBeenCalled()
      expect(await screen.findByText('Новый пароль отправлен по SMS на +992921234567')).toBeInTheDocument()
    })

    it('аккаунт стоит на прежнем номере (номер в карточке поправили): предупреждение, что вход переедет на номер из карточки', async () => {
      vi.mocked(parentAccessApi.status).mockResolvedValue(status(onAccount({ account: account({ phone: '+992900000001' }) })))
      renderControl()
      expect(
        await screen.findByText('Аккаунт сейчас на другом номере (+992900000001). Новый пароль уйдёт на номер из карточки, вход будет по нему.'),
      ).toBeInTheDocument()
    })

    it('номер в карточке совпадает с аккаунтом — предупреждения нет', async () => {
      renderControl()
      await mainButton()
      expect(screen.queryByText(/Аккаунт сейчас на другом номере/)).not.toBeInTheDocument()
    })

    it('сервер ответил 409 (аккаунта уже нет) — текст сервера виден, состояние перечитывается', async () => {
      vi.mocked(parentAccessApi.newPassword).mockRejectedValue({
        response: { status: 409, data: { message: 'Аккаунта с этим номером ещё нет. Нажмите «Дать доступ».' } },
      })
      renderControl()
      fireEvent.click(await mainButton())
      fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }))
      expect(await screen.findByText('Аккаунта с этим номером ещё нет. Нажмите «Дать доступ».')).toBeInTheDocument()
      await waitFor(() => expect(parentAccessApi.status).toHaveBeenCalledTimes(2))
    })
  })

  describe('подпись последнего нажатия', () => {
    it('«SMS отправлено 11.12 14:20 · родитель ещё не входил · Отправил(а): …»', async () => {
      vi.mocked(parentAccessApi.status).mockResolvedValue(
        status(onAccount({ last: { at: new Date(2026, 11, 11, 14, 20).toISOString(), ok: true, reason: null, by: 'Учитель Петрова' } })),
      )
      renderControl()
      expect(await screen.findByText('SMS отправлено 11.12 14:20 · родитель ещё не входил · Отправил(а): Учитель Петрова')).toBeInTheDocument()
      expect(await mainButton()).toHaveTextContent('Выдать новый пароль')
    })

    it('родитель уже входил — это видно', async () => {
      vi.mocked(parentAccessApi.status).mockResolvedValue(
        status(onAccount({ loggedIn: true, last: { at: new Date(2026, 11, 11, 9, 5).toISOString(), ok: true, reason: null, by: null } })),
      )
      renderControl()
      expect(await screen.findByText('SMS отправлено 11.12 09:05 · родитель вошёл')).toBeInTheDocument()
    })

    it('прошлое нажатие не удалось: «Не отправлено: …», повторить можно сразу', async () => {
      vi.mocked(parentAccessApi.status).mockResolvedValue(
        status(item({ last: { at: new Date(2026, 11, 11, 14, 20).toISOString(), ok: false, reason: 'NOT_CONFIGURED', by: 'Директор' } })),
      )
      renderControl()
      expect(await screen.findByText('Не отправлено: SMS пока не подключены. Пароль родителя не менялся.')).toBeInTheDocument()
      expect(await mainButton()).not.toBeDisabled()
    })

    it('SMS ушло, но запись не сделана (пароль или связь) — без слова «Не отправлено», с понятным действием', async () => {
      vi.mocked(parentAccessApi.status).mockResolvedValue(
        status(otherKids({ last: { at: new Date(2026, 11, 11, 14, 20).toISOString(), ok: false, reason: 'LINK_FAILED', by: null } })),
      )
      renderControl()
      expect(await screen.findByText('SMS ушло, но ребёнка не удалось добавить к аккаунту родителя. Нажмите кнопку ещё раз.')).toBeInTheDocument()
    })
  })

  describe('пауза, лимиты, номер', () => {
    it('пауза после отправки: кнопка выключена, видно «Повтор через N с»', async () => {
      vi.mocked(parentAccessApi.status).mockResolvedValue(status(onAccount({ retryAfter: 42 })))
      renderControl()
      expect(await screen.findByText(/Повтор через \d+ с/)).toBeInTheDocument()
      expect(await mainButton()).toBeDisabled()
    })

    it('429 от сервера: показываем ожидание', async () => {
      vi.mocked(parentAccessApi.give).mockRejectedValue({ response: { status: 429, data: { code: 'SMS_TOO_SOON', retryAfter: 30, message: 'x' } } })
      renderControl()
      fireEvent.click(await mainButton())
      fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }))
      expect(await screen.findByText('SMS на этот номер уже отправлялось. Подождите 30 с.')).toBeInTheDocument()
    })

    it('суточный лимит: кнопка выключена, причина видна', async () => {
      vi.mocked(parentAccessApi.status).mockResolvedValue(status(item({ dailyLimitReached: true, retryAfter: 7200 })))
      renderControl()
      expect(await screen.findByText('На сегодня лимит SMS на этот номер исчерпан')).toBeInTheDocument()
      expect(await mainButton()).toBeDisabled()
    })

    it('номер в поле изменён и не сохранён — кнопка выключена: SMS уйдёт на сохранённый номер', async () => {
      renderControl({ typedPhone: '+992 93 000 00 00' })
      expect(await screen.findByText('Сохраните карточку: SMS уходит на сохранённый номер')).toBeInTheDocument()
      expect(await mainButton()).toBeDisabled()
    })

    it('нет номера или он неверный — выключено с подсказкой', async () => {
      vi.mocked(parentAccessApi.status).mockResolvedValue(status(item({ phone: null })))
      const { unmount } = renderControl({ savedPhone: '', typedPhone: '' })
      expect(await screen.findByText('Укажите номер и сохраните карточку, чтобы дать доступ')).toBeInTheDocument()
      expect(await mainButton()).toBeDisabled()
      unmount()

      vi.mocked(parentAccessApi.status).mockResolvedValue(status(item({ phone: null, rawPhone: '12345678' })))
      renderControl({ savedPhone: '12345678', typedPhone: '12345678' })
      expect(await screen.findByText(/Номер указан неверно/)).toBeInTheDocument()
      expect(await mainButton()).toBeDisabled()
    })
  })

  it('на экране нет полей пароля и самого пароля', async () => {
    renderControl()
    await mainButton()
    expect(document.querySelectorAll('input')).toHaveLength(0)
  })
})
