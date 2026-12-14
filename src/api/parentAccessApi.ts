import { http } from './http'

/* ============================================================
   Доступ родителю по SMS: кнопка «Дать доступ» рядом с номером мамы или папы.
   Система сама создаёт пароль и отправляет SMS на номер из карточки ученика.
   Пароля здесь нет: ни в запросе, ни в ответе — его знает только получатель SMS.
   ============================================================ */

export type ParentRelation = 'MOTHER' | 'FATHER'

/** Почему доступ не выдан. Пароль родителя в этих случаях не менялся (кроме SAVE_FAILED: SMS ушло, пароль не сохранился). */
export type ParentSmsFailReason = 'NOT_CONFIGURED' | 'REJECTED' | 'NETWORK' | 'SAVE_FAILED'

export interface ParentAccessItem {
  relation: ParentRelation
  name: string | null
  /** Номер из карточки в виде +992…; null — номера нет или он не таджикский. */
  phone: string | null
  /** Номер, который не удалось распознать (показываем как есть). */
  rawPhone: string | null
  hasAccount: boolean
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
  created?: boolean
  reason?: ParentSmsFailReason
  message?: string
}

export const parentAccessApi = {
  status: (studentId: string) =>
    http.get<ParentAccessStatus>(`/v1/students/${studentId}/parent-access`).then((r) => r.data),

  /** Дать доступ: сервер создаст пароль и отправит SMS. Слишком часто — 429 с retryAfter. */
  give: (studentId: string, relation: ParentRelation) =>
    http.post<ParentAccessResult>(`/v1/students/${studentId}/parent-access`, { relation }).then((r) => r.data),
}
