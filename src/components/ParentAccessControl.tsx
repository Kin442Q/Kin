import { uiText } from '../i18n/uiText'
import { useCallback, useEffect, useState } from 'react'
import { App as AntdApp, Button, Popconfirm, Typography } from 'antd'
import { MessageOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'

import {
  parentAccessApi,
  type ParentAccessItem,
  type ParentAccessResult,
  type ParentAccount,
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
    case 'LINK_FAILED':
      return uiText("SMS ушло, но ребёнка не удалось добавить к аккаунту родителя. Нажмите кнопку ещё раз.")
    default:
      return fallback || uiText("Не удалось выдать доступ")
  }
}

/** «Али Рахимов, Зарина Рахимова, ещё 1»: дети аккаунта; чужие классы учитель видит числом, а не именами. */
export function childrenText(account: ParentAccount | null | undefined): string {
  if (!account) return '—'
  const names = [...account.children]
  if (account.hiddenChildren > 0) names.push(uiText("ещё {0}", account.hiddenChildren))
  return names.length ? names.join(', ') : '—'
}

const digits = (s?: string | null) => (s ?? '').replace(/\D/g, '')

interface Props {
  studentId: string
  relation: ParentRelation
  /** Номер, сохранённый в карточке: именно на него уйдёт SMS. */
  savedPhone?: string | null
  /** Что сейчас в поле формы (может быть ещё не сохранено). */
  typedPhone?: string | null
  /** Вызывается после нажатия кнопки (успешного или нет): окно вокруг может обновить свой список. */
  onChanged?: () => void
}

/**
 * Доступ родителю по SMS рядом с номером мамы или папы. Один номер — один аккаунт родителя, в нём все дети номера.
 *  - аккаунта на номер нет: «Дать доступ» создаёт его, система сама придумывает пароль и шлёт SMS с логином (номер)
 *    и паролем;
 *  - аккаунт есть, а этого ребёнка в нём нет: «Дать доступ» добавляет ребёнка к аккаунту, пароль не меняется;
 *  - ребёнок уже на аккаунте: видно, чей это аккаунт и какие в нём дети; доступна только кнопка «Выдать новый пароль»
 *    (прежний пароль перестаёт работать).
 * Пароль никто не видит и не вводит.
 */
export default function ParentAccessControl({ studentId, relation, savedPhone, typedPhone, onChanged }: Props) {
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

  const linked = !!item?.linked
  const account = item?.account ?? null
  const accountPhone = account?.phone ?? ''
  const kids = childrenText(account)

  /** Что сказать после ответа сервера. */
  const report = (res: ParentAccessResult) => {
    if (res.outcome === 'ALREADY_HAS_ACCESS') {
      message.info(
        uiText("Доступ уже есть: аккаунт {0} (дети: {1})", res.account?.phone ?? '', childrenText(res.account)) +
          '. ' +
          uiText("Чтобы выдать новый пароль, нажмите «Выдать новый пароль»."),
      )
    } else if (!res.sent) {
      message.error(smsFailureText(res.reason, res.message))
    } else if (res.outcome === 'LINKED') {
      message.success(uiText("Ребёнок добавлен к существующему аккаунту. SMS без пароля отправлено на {0}", res.phone))
    } else if (res.outcome === 'PASSWORD_RESET') {
      message.success(uiText("Новый пароль отправлен по SMS на {0}", res.phone))
    } else {
      message.success(uiText("SMS отправлено на {0}", res.phone))
    }
  }

  const run = async () => {
    setBusy(true)
    try {
      report(linked ? await parentAccessApi.newPassword(studentId, relation) : await parentAccessApi.give(studentId, relation))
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
      onChanged?.()
    }
  }

  const unsaved = digits(typedPhone) !== digits(savedPhone)
  const label = linked ? uiText("Выдать новый пароль") : uiText("Дать доступ")

  // Почему кнопка выключена (и подсказка рядом)
  let hint: string | null = null
  if (unsaved) hint = uiText("Сохраните карточку: SMS уходит на сохранённый номер")
  else if (item && !item.phone && item.rawPhone) hint = uiText("Номер указан неверно: нужен номер Таджикистана вида +992 XX XXX XX XX")
  else if (item && !item.phone) hint = uiText("Укажите номер и сохраните карточку, чтобы дать доступ")
  else if (item?.dailyLimitReached) hint = uiText("На сегодня лимит SMS на этот номер исчерпан")
  else if (seconds > 0) hint = uiText("Повтор через {0} с", seconds)
  const disabled = !item || !!hint

  // Чей аккаунт и какие в нём дети
  let accountLine = ''
  if (item?.hasAccount && account) {
    accountLine = linked
      ? uiText("Доступ уже есть: аккаунт {0} (дети: {1})", accountPhone, kids)
      : uiText("Аккаунт родителя на этот номер уже есть: {0} (дети: {1})", accountPhone, kids)
  }
  // Номер в карточке поправили после выдачи доступа: аккаунт стоит на прежнем номере
  const otherNumber = linked && !!accountPhone && !!item?.phone && accountPhone !== item.phone ? accountPhone : null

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
        text: item.last.reason === 'SAVE_FAILED' || item.last.reason === 'LINK_FAILED' ? reason : uiText("Не отправлено: {0}", reason),
        type: 'danger',
      }
    }
  } else if (item && !item.hasAccount) {
    status = { text: uiText("Доступ ещё не выдавался") }
  }

  // Вопрос перед отправкой: что именно произойдёт
  let title: string
  let description: string
  if (linked) {
    title = uiText("Отправить SMS с новым паролем на {0}?", item?.phone ?? '')
    description = uiText("Прежний пароль перестанет работать, родитель выйдет из приложения. Новый пароль придёт по SMS, вы его не увидите.")
  } else if (item?.hasAccount) {
    title = uiText("Добавить ребёнка к аккаунту родителя?")
    description = uiText("Аккаунт на {0} уже есть (дети: {1}). Ребёнок добавится к нему, пароль не изменится. Родителю уйдёт SMS без пароля.", accountPhone, kids)
  } else {
    title = uiText("Отправить SMS с логином и паролем на {0}?", item?.phone ?? '')
    description = uiText("Система сама создаст пароль и отправит его на этот номер. Вы пароль не увидите, родитель сменит его при первом входе.")
  }

  const who = relation === 'MOTHER' ? uiText("Мама") : uiText("Папа")

  return (
    <div
      data-testid={`parent-access-${relation}`}
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '-4px 0 12px' }}
    >
      <Popconfirm
        title={title}
        description={description}
        okText={uiText("Отправить")}
        cancelText={uiText("Отмена")}
        disabled={disabled}
        onConfirm={run}
      >
        <Button size="small" icon={<MessageOutlined />} loading={busy} disabled={disabled} aria-label={`${label}: ${who}`}>
          {label}
        </Button>
      </Popconfirm>
      {accountLine && (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {accountLine}
        </Text>
      )}
      {status.text && (
        <Text type={status.type} style={{ fontSize: 12 }}>
          {status.text}
        </Text>
      )}
      {otherNumber && (
        <Text type="warning" style={{ fontSize: 12 }}>
          {uiText("Аккаунт сейчас на другом номере ({0}). Новый пароль уйдёт на номер из карточки, вход будет по нему.", otherNumber)}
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
