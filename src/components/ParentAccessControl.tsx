import { uiText } from '../i18n/uiText'
import { useCallback, useEffect, useState } from 'react'
import { App as AntdApp, Button, Popconfirm, Typography } from 'antd'
import { MessageOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'

import {
  parentAccessApi,
  type ParentAccessItem,
  type ParentRelation,
  type ParentSmsFailReason,
} from '../api/parentAccessApi'
import { useCountdown } from '../hooks/useCountdown'

const { Text } = Typography

/** Понятная причина по коду; запасной вариант — текст сервера. */
export function smsFailureText(reason: ParentSmsFailReason | null | undefined, fallback?: string): string {
  switch (reason) {
    case 'NOT_CONFIGURED':
      return uiText("SMS пока не подключены. Пароль родителя не менялся.")
    case 'REJECTED':
      return uiText("SMS-оператор не принял сообщение (проверьте номер). Пароль родителя не менялся.")
    case 'NETWORK':
      return uiText("Не удалось связаться с SMS-оператором. Пароль родителя не менялся — попробуйте позже.")
    case 'SAVE_FAILED':
      return uiText("SMS ушло, но пароль не удалось сохранить, поэтому он не заработает. Нажмите кнопку ещё раз — придёт новый пароль.")
    default:
      return fallback || uiText("Не удалось выдать доступ")
  }
}

const digits = (s?: string | null) => (s ?? '').replace(/\D/g, '')

interface Props {
  studentId: string
  relation: ParentRelation
  /** Номер, сохранённый в карточке: именно на него уйдёт SMS. */
  savedPhone?: string | null
  /** Что сейчас в поле формы (может быть ещё не сохранено). */
  typedPhone?: string | null
}

/**
 * «Дать доступ» рядом с номером мамы или папы. Директор, админ или учитель класса нажимает кнопку,
 * система сама создаёт пароль и отправляет на номер SMS с логином (номер) и паролем. Пароль никто не видит
 * и не вводит. Повторное нажатие создаёт новый пароль — старый перестаёт работать.
 */
export default function ParentAccessControl({ studentId, relation, savedPhone, typedPhone }: Props) {
  const { message } = AntdApp.useApp()
  const [item, setItem] = useState<ParentAccessItem | null>(null)
  const [busy, setBusy] = useState(false)
  const { seconds, start } = useCountdown()

  const load = useCallback(async () => {
    try {
      const status = await parentAccessApi.status(studentId)
      const mine = status.items.find((i) => i.relation === relation) ?? null
      setItem(mine)
      start(mine?.retryAfter ?? 0)
    } catch {
      // состояние не загрузилось — кнопка просто остаётся без подписи
    }
  }, [studentId, relation, start])

  useEffect(() => {
    void load()
  }, [load])

  const give = async () => {
    setBusy(true)
    try {
      const res = await parentAccessApi.give(studentId, relation)
      if (res.sent) message.success(uiText("SMS отправлено на {0}", res.phone))
      else message.error(smsFailureText(res.reason, res.message))
    } catch (e: any) {
      const data = e?.response?.data
      const wait = Number(data?.retryAfter)
      if (e?.response?.status === 429 && wait > 0) {
        start(wait)
        message.warning(
          data?.code === 'SMS_DAILY_LIMIT'
            ? uiText("На сегодня лимит SMS на этот номер исчерпан")
            : uiText("SMS на этот номер уже отправлялось. Подождите {0} с.", wait),
        )
      } else {
        message.error(data?.message || uiText("Не удалось выдать доступ"))
      }
    } finally {
      setBusy(false)
      await load()
    }
  }

  const unsaved = digits(typedPhone) !== digits(savedPhone)
  const hasAccess = !!item && (item.hasAccount || item.last?.ok === true)
  const label = hasAccess ? uiText("Отправить новый пароль") : uiText("Дать доступ")

  // Почему кнопка выключена (и подсказка рядом)
  let hint: string | null = null
  if (unsaved) hint = uiText("Сохраните карточку: SMS уходит на сохранённый номер")
  else if (item && !item.phone && item.rawPhone) hint = uiText("Номер указан неверно: нужен номер Таджикистана вида +992 XX XXX XX XX")
  else if (item && !item.phone) hint = uiText("Укажите номер и сохраните карточку, чтобы дать доступ")
  else if (item?.dailyLimitReached) hint = uiText("На сегодня лимит SMS на этот номер исчерпан")
  else if (seconds > 0) hint = uiText("Повтор через {0} с", seconds)
  const disabled = !item || !!hint

  // Что было в последний раз
  let status: { text: string; type?: 'danger' | 'success' | 'secondary' } = { text: '', type: 'secondary' }
  if (item?.last) {
    const when = dayjs(item.last.at).format('DD.MM HH:mm')
    if (item.last.ok) {
      status = {
        text:
          uiText("SMS отправлено {0}", when) +
          ' · ' +
          (item.loggedIn ? uiText("родитель вошёл") : uiText("родитель ещё не входил")) +
          (item.last.by ? ' · ' + uiText("Отправил(а): {0}", item.last.by) : ''),
        type: 'success',
      }
    } else {
      const reason = smsFailureText(item.last.reason)
      status = {
        text: item.last.reason === 'SAVE_FAILED' ? reason : uiText("Не отправлено: {0}", reason),
        type: 'danger',
      }
    }
  } else if (item) {
    status = { text: item.hasAccount ? uiText("Аккаунт родителя уже есть") : uiText("Доступ ещё не выдавался") }
  }

  const who = relation === 'MOTHER' ? uiText("Мама") : uiText("Папа")

  return (
    <div
      data-testid={`parent-access-${relation}`}
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '-4px 0 12px' }}
    >
      <Popconfirm
        title={uiText("Отправить SMS с логином и паролем на {0}?", item?.phone ?? '')}
        description={
          hasAccess
            ? uiText("Прежний пароль перестанет работать: родителю придёт новый. Вы пароль не увидите.")
            : uiText("Система сама создаст пароль и отправит его на этот номер. Вы пароль не увидите, родитель сменит его при первом входе.")
        }
        okText={uiText("Отправить")}
        cancelText={uiText("Отмена")}
        disabled={disabled}
        onConfirm={give}
      >
        <Button size="small" icon={<MessageOutlined />} loading={busy} disabled={disabled} aria-label={`${label}: ${who}`}>
          {label}
        </Button>
      </Popconfirm>
      {status.text && (
        <Text type={status.type} style={{ fontSize: 12 }}>
          {status.text}
        </Text>
      )}
      {hint && (
        <Text type="warning" style={{ fontSize: 12 }}>
          {hint}
        </Text>
      )}
    </div>
  )
}
