import { http } from './http'

/* ============================================================
   Доступ родителю по SMS: кнопки «Дать доступ» и «Выдать новый пароль» рядом с номером мамы или папы.
   Один номер — один аккаунт родителя в школе, в нём все дети этого номера.
   Пароля здесь нет: ни в запросе, ни в ответе — его знает только получатель SMS.
   ============================================================ */

export type ParentRelation = 'MOTHER' | 'FATHER'

/**
 * Почему доступ не выдан. Пароль родителя в этих случаях не менялся (кроме SAVE_FAILED и LINK_FAILED: SMS ушло,
 * а запись в базу не сделана).
 */
export type ParentSmsFailReason = 'NOT_CONFIGURED' | 'REJECTED' | 'NETWORK' | 'SAVE_FAILED' | 'LINK_FAILED'

/**
 * Чем закончилось нажатие: CREATED — аккаунт создан, пароль ушёл по SMS; LINKED — ребёнок добавлен к существующему
 * аккаунту, пароль не менялся; PASSWORD_RESET — выдан новый пароль; ALREADY_HAS_ACCESS — ребёнок уже на аккаунте,
 * ничего не отправлялось.
 */
export type ParentAccessOutcome = 'CREATED' | 'LINKED' | 'PASSWORD_RESET' | 'ALREADY_HAS_ACCESS'

/** Аккаунт родителя: логин и дети (учитель видит имена только детей своих классов, остальных — числом). */
export interface ParentAccount {
  /** Логин: +992…. Может отличаться от номера в карточке, если его потом поправили. */
  phone: string | null
  children: string[]
  hiddenChildren: number
}

export interface ParentAccessItem {
  relation: ParentRelation
  name: string | null
  /** Номер из карточки в виде +992…; null — номера нет или он не таджикский. */
  phone: string | null
  /** Номер, который не удалось распознать (показываем как есть). */
  rawPhone: string | null
  /** В школе уже есть аккаунт родителя на этот номер. */
  hasAccount: boolean
  /** Этот ребёнок уже на этом аккаунте: «Дать доступ» не нужен, нужен только «Выдать новый пароль». */
  linked: boolean
  account: ParentAccount | null
  loggedIn: boolean
  last: null | { at: string; ok: boolean; reason: ParentSmsFailReason | null; by: string | null }
  /** Через сколько секунд кнопку можно нажать снова (0 — сразу). */
  retryAfter: number
  dailyLimitReached: boolean
}

export interface ParentAccessStatus {
  studentId: string
  /** Подключён ли SMS-провайдер на сервере. */
  configured: boolean
  items: ParentAccessItem[]
}

export interface ParentAccessResult {
  sent: boolean
  relation: ParentRelation
  phone: string
  at: string
  outcome?: ParentAccessOutcome
  account?: ParentAccount
  reason?: ParentSmsFailReason
  message?: string
}

export const parentAccessApi = {
  status: (studentId: string) =>
    http.get<ParentAccessStatus>(`/v1/students/${studentId}/parent-access`).then((r) => r.data),

  /**
   * Дать доступ. Аккаунта на номер нет — сервер создаст его и отправит пароль по SMS; аккаунт есть — добавит к нему
   * ребёнка, пароль не изменится. Слишком часто — 429 с retryAfter.
   */
  give: (studentId: string, relation: ParentRelation) =>
    http.post<ParentAccessResult>(`/v1/students/${studentId}/parent-access`, { relation }).then((r) => r.data),

  /** Выдать новый пароль родителю, чей аккаунт уже есть: прежний пароль и сессии закрываются, новый уходит по SMS. */
  newPassword: (studentId: string, relation: ParentRelation) =>
    http
      .post<ParentAccessResult>(`/v1/students/${studentId}/parent-access/new-password`, { relation })
      .then((r) => r.data),
}
