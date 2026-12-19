import { http } from './http'

/* ============================================================
   Доступ родителю по SMS: кнопки «Дать доступ» и «Выдать новый пароль» рядом с номером мамы или папы.
   Один номер — один аккаунт родителя в школе, в нём все дети этого номера.
   Пароля здесь нет: ни в запросе, ни в ответе — его знает только получатель SMS.
   ============================================================ */

export type ParentRelation = 'MOTHER' | 'FATHER'

/**
 * Почему доступ не выдан. Пароль родителя в этих случаях не менялся (кроме SAVE_FAILED и LINK_FAILED: SMS ушло,
 * а запись в базу не сделана; LINK_FAILED сервер больше не отдаёт, остался для старых записей журнала).
 */
export type ParentSmsFailReason = 'NOT_CONFIGURED' | 'REJECTED' | 'NETWORK' | 'SAVE_FAILED' | 'LINK_FAILED'

/**
 * Чем закончилось нажатие (при успехе родителю всегда уходят логин и новый пароль): CREATED — аккаунт создан;
 * LINKED — ребёнок добавлен к существующему аккаунту, пароль заменён новым; PASSWORD_RESET — ребёнок уже был на
 * аккаунте, прежний пароль закрыт, новый отправлен.
 */
export type ParentAccessOutcome = 'CREATED' | 'LINKED' | 'PASSWORD_RESET'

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
   * Дать доступ: родителю на номер из карточки уходит SMS с логином и НОВЫМ паролем. Аккаунта на номер нет — сервер
   * создаст его; аккаунт есть — добавит к нему ребёнка (если его там нет) и заменит пароль. Слишком часто — 429 с
   * retryAfter.
   */
  give: (studentId: string, relation: ParentRelation) =>
    http.post<ParentAccessResult>(`/v1/students/${studentId}/parent-access`, { relation }).then((r) => r.data),
}
