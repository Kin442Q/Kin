import { localizeCopy, uiText } from '../i18n/uiText'
import { useEffect, useState } from 'react'
import { App as AntdApp, Spin } from 'antd'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { accessApi } from '../api/accessApi'
import { SP, SproutLogo } from '../components/sprout'
import { useAuthStore } from '../store/authStore'

type BadReason = 'INVALID' | 'EXPIRED' | 'USED' | 'NO_TOKEN'

type PageState =
  | { status: 'loading' }
  | { status: 'ok'; email: string }
  | { status: 'bad'; reason: BadReason }
  | { status: 'done'; email: string }

const BAD_TEXT: Record<BadReason, string> = localizeCopy({
  NO_TOKEN: 'В адресе нет ссылки для подтверждения почты. Откройте ссылку из письма целиком.',
  INVALID: 'Ссылка недействительна. Возможно, её заменила более новая.',
  EXPIRED: 'Срок действия ссылки истёк.',
  USED: 'Эта ссылка уже использована.',
})

/**
 * Страница по ссылке из письма «Подтвердите новую почту». Открывается без входа: ссылка приходит
 * только на новый адрес, поэтому тот, кто её открыл, владеет этим ящиком. Почта меняется по кнопке,
 * а не при открытии страницы: почтовые программы и антивирусы сами открывают ссылки из писем.
 */
export default function ConfirmEmailPage() {
  const navigate = useNavigate()
  const { message } = AntdApp.useApp()
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [state, setState] = useState<PageState>(token ? { status: 'loading' } : { status: 'bad', reason: 'NO_TOKEN' })
  const [saving, setSaving] = useState(false)
  const signedIn = useAuthStore((s) => !!s.token)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    accessApi
      .inspectEmailChange(token)
      .then((d) => {
        if (cancelled) return
        setState(d.valid ? { status: 'ok', email: d.email } : { status: 'bad', reason: d.reason })
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'bad', reason: 'INVALID' })
      })
    return () => {
      cancelled = true
    }
  }, [token])

  const confirm = async () => {
    setSaving(true)
    try {
      const res = await accessApi.confirmEmailChange(token)
      setState({ status: 'done', email: res.email })
    } catch (e: any) {
      message.error(e?.response?.data?.message || uiText("Не удалось подтвердить почту. Попробуйте позже."))
    } finally {
      setSaving(false)
    }
  }

  const title =
    state.status === 'done'
      ? uiText("Почта подтверждена")
      : state.status === 'bad'
        ? uiText("Ссылка не работает")
        : uiText("Подтверждение почты")

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        padding: 16,
        background: `linear-gradient(160deg, ${SP.primarySoft} 0%, ${SP.bg} 55%)`,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 540,
          background: SP.solid,
          border: `1px solid ${SP.borderSoft}`,
          borderRadius: 28,
          padding: 'clamp(28px, 6vw, 48px)',
          boxShadow: '0 28px 70px -28px rgba(15,42,34,0.4)',
        }}
      >
        <div style={{ marginBottom: 28 }}>
          <SproutLogo size={28} />
        </div>

        <h2 style={{ margin: 0, fontSize: 32, fontWeight: 800, lineHeight: 1.15, letterSpacing: '-0.02em', color: SP.text }}>{title}</h2>

        {state.status === 'loading' && (
          <div style={{ textAlign: 'center', padding: '36px 0' }}>
            <Spin />
          </div>
        )}

        {state.status === 'bad' && (
          <>
            <p style={{ color: SP.textMid, fontSize: 16, lineHeight: 1.5, margin: '12px 0 8px' }}>{BAD_TEXT[state.reason]}</p>
            <p style={{ color: SP.muted, fontSize: 14, lineHeight: 1.5, margin: '0 0 26px' }}>
              {uiText("Чтобы получить новую ссылку, откройте «Настройки» и нажмите «Отправить письмо ещё раз».")}
            </p>
            <button type="button" className="sp-btn-primary" style={{ width: '100%', padding: 17, fontSize: 17 }} onClick={() => navigate(signedIn ? '/' : '/login')}>
              {signedIn ? uiText("В приложение") : uiText("На страницу входа")}
            </button>
          </>
        )}

        {state.status === 'ok' && (
          <>
            <p style={{ color: SP.textMid, fontSize: 16, lineHeight: 1.5, margin: '10px 0 28px' }}>
              {uiText("Вы входите в систему под новым адресом:")} <b style={{ color: SP.text }}>{state.email}</b>. {uiText("Пароль останется прежним.")}
            </p>
            <button type="button" className="sp-btn-primary" style={{ width: '100%', padding: 17, fontSize: 17 }} onClick={confirm} disabled={saving}>
              {saving ? uiText("Подтверждаем…") : uiText("Подтвердить почту")}
            </button>
          </>
        )}

        {state.status === 'done' && (
          <>
            <p style={{ color: SP.textMid, fontSize: 16, lineHeight: 1.5, margin: '12px 0 28px' }}>
              {uiText("Готово. Теперь для входа используйте")} <b style={{ color: SP.text }}>{state.email}</b>. {uiText("Ссылка из письма больше не действует.")}
            </p>
            <button type="button" className="sp-btn-primary" style={{ width: '100%', padding: 17, fontSize: 17 }} onClick={() => navigate(signedIn ? '/' : '/login')}>
              {signedIn ? uiText("В приложение") : uiText("Войти")}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
