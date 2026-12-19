import { uiText } from '../i18n/uiText'
import { useEffect, useState } from 'react'
import { Alert, App as AntdApp, Button, Modal, Typography } from 'antd'
import { SendOutlined } from '@ant-design/icons'

import type { AccessGrant, MailFailure } from '../api/accessApi'
import { useCountdown } from '../hooks/useCountdown'

/** Сколько живёт ссылка из письма, если сервер не сказал (приглашение). */
const DEFAULT_LINK_HOURS = 48

interface Props {
  /** Чем закончилась выдача доступа; null — окно закрыто. */
  grant: AccessGrant | null
  /** Повторная отправка приглашения; без неё кнопки «ещё раз» нет. Возвращает новый итог. */
  onRetry?: () => Promise<AccessGrant>
  onClose: () => void
}

/** Короткое объяснение, почему письмо не ушло. */
export function mailFailureText(reason: MailFailure, detail?: string): string {
  if (reason === 'NOT_CONFIGURED') return uiText("Почта на сервере ещё не настроена.")
  if (reason === 'REJECTED') {
    const d = detail ? `: ${detail.replace(/\.+$/, '')}` : ''
    return uiText("Почтовый сервис отклонил письмо{0}. Проверьте, что домен отправителя подтверждён.", d)
  }
  return uiText("Не удалось связаться с почтовым сервисом.")
}

/**
 * Итог выдачи доступа. Пароля здесь нет: письмо со ссылкой ушло, и человек сам задаст пароль,
 * либо письмо не ушло — тогда видна причина и можно отправить приглашение ещё раз.
 * После успешной отправки кнопка «Отправить письмо ещё раз» ждёт паузу, которую задаёт сервер.
 */
export default function AccessResultModal({ grant, onRetry, onClose }: Props) {
  const { message } = AntdApp.useApp()
  const [current, setCurrent] = useState<AccessGrant | null>(grant)
  const [retrying, setRetrying] = useState(false)
  const { seconds, start } = useCountdown()

  useEffect(() => {
    setCurrent(grant)
    start(grant?.resendAfter ?? 0)
  }, [grant, start])

  const retry = async () => {
    if (!onRetry || seconds > 0) return
    try {
      setRetrying(true)
      const next = await onRetry()
      setCurrent(next)
      start(next.resendAfter ?? 0)
    } catch (e: any) {
      // 429: письмо только что уходило. Если оно дошло — просто ждём, без красной ошибки.
      const wait = Number(e?.response?.data?.retryAfter)
      if (wait > 0) {
        start(wait)
        if (current?.sent) return
      }
      message.error(e?.response?.data?.message || uiText("Не удалось отправить письмо. Попробуйте позже."))
    } finally {
      setRetrying(false)
    }
  }

  const sent = !!current && current.sent
  const reset = current?.sent === true && current.purpose === 'RESET'

  return (
    <Modal
      open={!!current}
      onCancel={onClose}
      title={sent ? (reset ? uiText("Письмо отправлено") : uiText("Приглашение отправлено")) : uiText("Письмо не отправлено")}
      destroyOnClose
      footer={
        <>
          {current && !current.sent && onRetry && (
            <Button icon={<SendOutlined />} loading={retrying} disabled={seconds > 0} onClick={retry}>
              {" " + uiText("Отправить приглашение ещё раз") + " "}</Button>
          )}
          {current?.sent && onRetry && (
            <Button icon={<SendOutlined />} loading={retrying} disabled={seconds > 0} onClick={retry}>
              {" " + uiText("Отправить письмо ещё раз") + " "}</Button>
          )}
          <Button type="primary" onClick={onClose}>
            {" " + uiText("Готово") + " "}</Button>
        </>
      }
    >
      {current?.sent && (
        <Alert
          type="success"
          showIcon
          message={uiText("Письмо ушло на {0}", current.email)}
          description={uiText("Человек откроет ссылку из письма и сам придумает пароль — вам знать его не нужно. Ссылка действует {0} ч. и открывается один раз.", current.hours ?? DEFAULT_LINK_HOURS)}
        />
      )}

      {current?.sent && onRetry && seconds > 0 && (
        <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
          {uiText("Письмо отправлено. Подождите {0} сек. перед повтором.", seconds)}
        </Typography.Paragraph>
      )}

      {current && !current.sent && (
        <Alert
          type="warning"
          showIcon
          message={uiText("Письмо на {0} не ушло", current.email)}
          description={uiText("{0} Аккаунт уже создан: когда почта заработает, отправьте приглашение ещё раз. Пароль никому не передаётся.", mailFailureText(current.reason, current.detail))}
        />
      )}
    </Modal>
  )
}
