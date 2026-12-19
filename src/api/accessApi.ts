import { http } from './http'

/* ============================================================
   Выдача доступа без паролей от админа и смена своего пароля.
   Админ пароль не вводит и не видит: человек получает письмо со ссылкой
   и сам задаёт пароль. Не ушло письмо — аккаунт остаётся, приглашение
   можно отправить ещё раз.
   ============================================================ */

/** Почему письмо не ушло: почта не настроена, провайдер отклонил, нет связи. */
export type MailFailure = 'NOT_CONFIGURED' | 'REJECTED' | 'NETWORK'

/**
 * Итог выдачи доступа. purpose/hours — что за ссылка ушла и сколько она живёт;
 * resendAfter — через сколько секунд сервер разрешит отправить письмо ещё раз (нет — можно сразу).
 */
export type AccessGrant =
  | { sent: true; email: string; purpose?: 'INVITE' | 'RESET'; hours?: number; resendAfter?: number }
  | { sent: false; email: string; reason: MailFailure; detail?: string; resendAfter?: number }

export const accessApi = {
  /**
   * Отправить учителю, администратору или родителю своей школы письмо со ссылкой:
   * приглашение (если ещё не входил) или смена пароля.
   */
  sendLink: (userId: string) => http.post<AccessGrant>(`/v1/access/users/${userId}/send-link`).then((r) => r.data),

  /** Сменить свой пароль. Остальные устройства выходят, это остаётся с новой сессией. */
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    http.post<{ accessToken: string }>('/v1/auth/change-password', body).then((r) => r.data),

  /**
   * Сменить свой email (он же логин). Нужен текущий пароль. Почта меняется не сразу: на НОВЫЙ адрес
   * уходит письмо со ссылкой, и логин меняется, когда человек нажмёт на неё.
   */
  changeEmail: (body: { currentPassword: string; newEmail: string }) =>
    http.post<EmailChangeResult>('/v1/auth/change-email', body).then((r) => r.data),

  /** Текущий логин и смена почты, ожидающая подтверждения (если есть). */
  emailChangeStatus: () =>
    http.get<{ email: string; pending: EmailChangeState | null }>('/v1/auth/change-email').then((r) => r.data),

  /** Отправить письмо с подтверждением новой почты ещё раз. Только для себя, не чаще раза в минуту (иначе 429 с retryAfter). */
  resendEmailChange: () => http.post<EmailChangeResult>('/v1/auth/change-email/resend').then((r) => r.data),

  /** Страница по ссылке из письма: проверить ссылку до нажатия «Подтвердить». Без входа. */
  inspectEmailChange: (token: string) =>
    http.get<EmailChangeInspection>(`/v1/auth/change-email/confirm/${encodeURIComponent(token)}`).then((r) => r.data),

  /** Подтвердить новую почту по одноразовой ссылке из письма. Без входа. */
  confirmEmailChange: (token: string) =>
    http.post<{ ok: true; email: string }>('/v1/auth/change-email/confirm', { token }).then((r) => r.data),
}

/** Смена почты, ожидающая подтверждения. Адрес целиком видит только сам владелец аккаунта. */
export interface EmailChangeState {
  pendingEmail: string
  expiresAt: string
  /** Через сколько секунд можно отправить письмо ещё раз (0 — сразу). */
  resendAfter: number
}

export type EmailChangeResult = EmailChangeState &
  ({ sent: true } | { sent: false; reason: MailFailure; detail?: string })

export type EmailChangeInspection =
  | { valid: true; email: string; expiresAt: string }
  | { valid: false; reason: 'INVALID' | 'EXPIRED' | 'USED' }
