import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, configure } from '@testing-library/react'
import { App as AntdApp } from 'antd'

import AccessResultModal, { mailFailureText } from './AccessResultModal'
import type { AccessGrant } from '../api/accessApi'

// antd-окна в jsdom рисуются небыстро
vi.setConfig({ testTimeout: 20_000 })
configure({ asyncUtilTimeout: 8_000 })

function renderModal(grant: AccessGrant | null, onRetry?: () => Promise<AccessGrant>) {
  return render(
    <AntdApp>
      <AccessResultModal grant={grant} onRetry={onRetry} onClose={() => {}} />
    </AntdApp>,
  )
}

describe('AccessResultModal', () => {
  it('письмо ушло: адрес и объяснение «сам придумает пароль», никакого пароля', async () => {
    renderModal({ sent: true, email: 'maria@school.tj' })

    expect(await screen.findByText('Письмо ушло на maria@school.tj')).toBeInTheDocument()
    expect(screen.getByText(/сам придумает пароль/)).toBeInTheDocument()
    expect(screen.queryByText(/Временный пароль/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Печать|Скопировать/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Готово' })).toBeInTheDocument()
  })

  it('письмо не ушло: причина понятными словами и никакого пароля', async () => {
    renderModal({ sent: false, email: 'maria@school.tj', reason: 'NOT_CONFIGURED' }, vi.fn())

    expect(await screen.findByText('Письмо на maria@school.tj не ушло')).toBeInTheDocument()
    expect(screen.getByText(/Почта на сервере ещё не настроена/)).toBeInTheDocument()
    expect(screen.getByText(/Пароль никому не передаётся/)).toBeInTheDocument()
    expect(screen.queryByText(/Временный пароль|Пароль виден только сейчас/)).not.toBeInTheDocument()
  })

  it('«Отправить приглашение ещё раз» шлёт повторно и показывает новый итог', async () => {
    const onRetry = vi.fn().mockResolvedValue({ sent: true, email: 'maria@school.tj' } satisfies AccessGrant)
    renderModal({ sent: false, email: 'maria@school.tj', reason: 'NETWORK' }, onRetry)

    fireEvent.click(await screen.findByRole('button', { name: /Отправить приглашение ещё раз/ }))

    await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Письмо ушло на maria@school.tj')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Отправить приглашение ещё раз/ })).not.toBeInTheDocument()
  })

  it('без onRetry кнопки повторной отправки нет', async () => {
    renderModal({ sent: false, email: 'maria@school.tj', reason: 'NETWORK' })

    expect(await screen.findByText('Письмо на maria@school.tj не ушло')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Отправить приглашение ещё раз/ })).not.toBeInTheDocument()
  })

  it('письмо ушло: срок ссылки берётся из ответа сервера (2 часа для смены пароля)', async () => {
    renderModal({ sent: true, email: 'maria@school.tj', purpose: 'RESET', hours: 2 })

    expect(await screen.findByText('Письмо отправлено')).toBeInTheDocument()
    expect(screen.getByText(/Ссылка действует 2 ч\. и открывается один раз/)).toBeInTheDocument()
    expect(screen.queryByText('Приглашение отправлено')).not.toBeInTheDocument()
  })

  it('без срока в ответе сказано про 48 часов, как у приглашения', async () => {
    renderModal({ sent: true, email: 'maria@school.tj' })

    expect(await screen.findByText(/Ссылка действует 48 ч\./)).toBeInTheDocument()
    expect(screen.getByText('Приглашение отправлено')).toBeInTheDocument()
  })

  describe('«Отправить письмо ещё раз» после успешной отправки', () => {
    it('кнопка есть и сразу работает, если сервер не просит ждать', async () => {
      const onRetry = vi.fn().mockResolvedValue({ sent: true, email: 'maria@school.tj' } satisfies AccessGrant)
      renderModal({ sent: true, email: 'maria@school.tj' }, onRetry)

      const button = await screen.findByRole('button', { name: /Отправить письмо ещё раз/ })
      expect(button).toBeEnabled()
      expect(screen.queryByText(/Подождите/)).not.toBeInTheDocument()

      fireEvent.click(button)
      await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1))
    })

    it('без onRetry кнопки нет', async () => {
      renderModal({ sent: true, email: 'maria@school.tj', resendAfter: 60 })

      expect(await screen.findByText('Письмо ушло на maria@school.tj')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Отправить письмо ещё раз/ })).not.toBeInTheDocument()
      expect(screen.queryByText(/Подождите/)).not.toBeInTheDocument()
    })

    it('сервер просит подождать: кнопка выключена и видно, сколько секунд осталось', async () => {
      const onRetry = vi.fn()
      renderModal({ sent: true, email: 'maria@school.tj', resendAfter: 60 }, onRetry)

      const button = await screen.findByRole('button', { name: /Отправить письмо ещё раз/ })
      expect(button).toBeDisabled()
      expect(screen.getByText(/Письмо отправлено\. Подождите \d+ сек\. перед повтором/)).toBeInTheDocument()

      fireEvent.click(button)
      expect(onRetry).not.toHaveBeenCalled()
    })

    it('после повторной отправки снова ждём то, что назвал сервер', async () => {
      const onRetry = vi.fn().mockResolvedValue({ sent: true, email: 'maria@school.tj', resendAfter: 45 } satisfies AccessGrant)
      renderModal({ sent: true, email: 'maria@school.tj' }, onRetry)

      fireEvent.click(await screen.findByRole('button', { name: /Отправить письмо ещё раз/ }))

      await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1))
      expect(await screen.findByText(/Подождите (4[0-5]) сек\./)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Отправить письмо ещё раз/ })).toBeDisabled()
    })

    it('429 от сервера: без красной ошибки, просто начинается отсчёт по retryAfter', async () => {
      const onRetry = vi.fn().mockRejectedValue({
        response: { status: 429, data: { message: 'Письмо уже отправлено. Подождите 30 сек. перед повтором.', retryAfter: 30 } },
      })
      renderModal({ sent: true, email: 'maria@school.tj' }, onRetry)

      fireEvent.click(await screen.findByRole('button', { name: /Отправить письмо ещё раз/ }))

      expect(await screen.findByText(/Подождите (29|30) сек\./)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Отправить письмо ещё раз/ })).toBeDisabled()
      expect(screen.queryByText(/Письмо уже отправлено\. Подождите/)).not.toBeInTheDocument()
      expect(screen.getByText('Письмо ушло на maria@school.tj')).toBeInTheDocument()
    })

    it('другая ошибка: письмо не потеряно, показана причина от сервера', async () => {
      const onRetry = vi.fn().mockRejectedValue({ response: { status: 500, data: { message: 'Сервер недоступен' } } })
      renderModal({ sent: true, email: 'maria@school.tj' }, onRetry)

      fireEvent.click(await screen.findByRole('button', { name: /Отправить письмо ещё раз/ }))

      expect(await screen.findByText('Сервер недоступен')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Отправить письмо ещё раз/ })).toBeEnabled()
    })
  })

  it('письмо не ушло, а повтор упёрся в паузу: ошибка от сервера видна, отсчёт идёт', async () => {
    const onRetry = vi.fn().mockRejectedValue({
      response: { status: 429, data: { message: 'Письмо уже отправлено. Подождите 20 сек. перед повтором.', retryAfter: 20 } },
    })
    renderModal({ sent: false, email: 'maria@school.tj', reason: 'NETWORK' }, onRetry)

    fireEvent.click(await screen.findByRole('button', { name: /Отправить приглашение ещё раз/ }))

    expect(await screen.findByText(/Письмо уже отправлено\. Подождите 20 сек\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Отправить приглашение ещё раз/ })).toBeDisabled()
  })

  it('окно закрыто (grant = null) — ничего не показывает', () => {
    renderModal(null)
    expect(screen.queryByText(/Приглашение отправлено|Письмо не отправлено/)).not.toBeInTheDocument()
  })
})

describe('mailFailureText', () => {
  it('три причины — три разных фразы; сообщение провайдера и подсказка про домен', () => {
    expect(mailFailureText('NOT_CONFIGURED')).toMatch(/ещё не настроена/)
    expect(mailFailureText('NETWORK')).toMatch(/связаться с почтовым сервисом/)
    const rejected = mailFailureText('REJECTED', 'The domain is not verified.')
    expect(rejected).toContain('The domain is not verified')
    expect(rejected).not.toContain('..')
    expect(rejected).toMatch(/домен отправителя подтверждён/)
  })
})
