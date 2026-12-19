import { uiText } from '../i18n/uiText'
import { useCallback, useEffect, useState } from 'react'
import { Alert, App as AntdApp, Button, Card, Form, Input } from 'antd'
import { MailOutlined } from '@ant-design/icons'

import { accessApi, type EmailChangeState, type MailFailure } from '../api/accessApi'
import { useCountdown } from '../hooks/useCountdown'
import { useAuthStore } from '../store/authStore'

interface Values {
  newEmail: string
  current: string
}

/** Почему письмо не ушло — человеческим языком, без технических деталей провайдера. */
function failureText(reason: MailFailure): string {
  return reason === 'NOT_CONFIGURED'
    ? uiText("Письмо не отправлено: почта на сервере не настроена. Сообщите администратору.")
    : uiText("Письмо не удалось отправить. Попробуйте ещё раз чуть позже.")
}

/**
 * Смена своего email (он же логин). Нужен текущий пароль. Почта меняется не сразу: на НОВЫЙ адрес
 * уходит письмо со ссылкой, логин меняется, когда человек нажмёт на неё. Пока письмо ждёт подтверждения,
 * рядом с формой видна кнопка «Отправить письмо ещё раз» (не чаще раза в минуту).
 */
export default function ChangeEmailForm() {
  const { message } = AntdApp.useApp()
  const [form] = Form.useForm<Values>()
  const [saving, setSaving] = useState(false)
  const [resending, setResending] = useState(false)
  const [pending, setPending] = useState<EmailChangeState | null>(null)
  const { seconds, start } = useCountdown()
  const email = useAuthStore((s) => s.user?.email)
  const updateUser = useAuthStore((s) => s.updateUser)

  // Что сейчас на сервере: ожидающая смена и логин. Так кнопка видна и после перезагрузки страницы,
  // а если почту подтвердили в другой вкладке или на телефоне, форма сама покажет новый логин.
  const refresh = useCallback(async () => {
    try {
      const res = await accessApi.emailChangeStatus()
      setPending(res.pending)
      start(res.pending?.resendAfter ?? 0)
      if (res.email && res.email !== useAuthStore.getState().user?.email) updateUser({ email: res.email })
    } catch {
      /* форма остаётся рабочей и без этого запроса */
    }
  }, [start, updateUser])

  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])

  /** 429: письмо уже отправлено, сервер говорит, через сколько можно повторить. */
  const tooSoon = (e: any): boolean => {
    const wait = Number(e?.response?.data?.retryAfter)
    if (e?.response?.status !== 429 || !(wait > 0)) return false
    start(wait)
    return true
  }

  const onFinish = async (v: Values) => {
    setSaving(true)
    try {
      const res = await accessApi.changeEmail({ currentPassword: v.current, newEmail: v.newEmail.trim() })
      setPending(res)
      start(res.resendAfter)
      form.resetFields()
      if (res.sent) message.success(uiText("Письмо отправлено на {0}. Почта изменится после подтверждения.", res.pendingEmail))
      else message.warning(failureText(res.reason))
    } catch (e: any) {
      if (!tooSoon(e)) message.error(e?.response?.data?.message || uiText("Не удалось сменить email"))
    } finally {
      setSaving(false)
    }
  }

  const resend = async () => {
    setResending(true)
    try {
      const res = await accessApi.resendEmailChange()
      setPending(res)
      start(res.resendAfter)
      if (res.sent) message.success(uiText("Письмо отправлено ещё раз. Прежняя ссылка больше не работает."))
      else message.warning(failureText(res.reason))
    } catch (e: any) {
      if (!tooSoon(e)) {
        message.error(e?.response?.data?.message || uiText("Не удалось отправить письмо ещё раз"))
        // заявки уже нет (подтверждена, просрочена, адрес занят): показываем правду
        void refresh()
      }
    } finally {
      setResending(false)
    }
  }

  return (
    <Form form={form} layout="vertical" requiredMark={false} onFinish={onFinish}>
      <p style={{ marginTop: 0 }}>
        {uiText("Сейчас вы входите как")} <b>{email}</b>
      </p>

      {pending && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={uiText("Подтвердите новую почту")}
          description={
            <div>
              <p style={{ margin: '0 0 8px' }}>
                {uiText("Мы отправили письмо на {0}. Почта для входа изменится, когда вы нажмёте на ссылку в письме. Ссылка действует 24 часа. Если письма нет, проверьте папку «Спам».", pending.pendingEmail)}
              </p>
              <Button onClick={resend} loading={resending} disabled={seconds > 0}>
                {uiText("Отправить письмо ещё раз")}
              </Button>
              {seconds > 0 && (
                <p role="status" style={{ margin: '8px 0 0', opacity: 0.8 }}>
                  {uiText("Письмо отправлено. Подождите {0} сек. перед повтором.", seconds)}
                </p>
              )}
              <p style={{ margin: '8px 0 0', opacity: 0.8 }}>
                {uiText("Ошиблись в адресе? Укажите другой ниже: прежняя ссылка перестанет работать.")}
              </p>
            </div>
          }
        />
      )}

      <Form.Item
        name="newEmail"
        label={uiText("Новый email")}
        rules={[
          { required: true, message: uiText("Введите новый email") },
          { type: 'email', message: uiText("Некорректный email") },
        ]}
      >
        <Input prefix={<MailOutlined />} autoComplete="email" placeholder="new@example.com" disabled={saving} />
      </Form.Item>
      <Form.Item name="current" label={uiText("Текущий пароль")} rules={[{ required: true, message: uiText("Введите текущий пароль") }]}>
        <Input.Password autoComplete="current-password" disabled={saving} />
      </Form.Item>
      <Button type="primary" htmlType="submit" loading={saving}>
        {uiText("Сменить email")}
      </Button>
    </Form>
  )
}

/** Карточка «Email для входа» для страницы настроек. */
export function ChangeEmailCard() {
  return (
    <Card className="glass" bordered={false} title={<><MailOutlined /> {uiText("Email для входа")}</>} style={{ maxWidth: 460 }}>
      <ChangeEmailForm />
    </Card>
  )
}
