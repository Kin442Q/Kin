/**
 * Телефоны Таджикистана. Номер приводится к одному виду «+992XXXXXXXXX» (9 цифр после кода страны):
 * так его хранит аккаунт родителя, так он уходит провайдеру SMS и так же его ищет вход по телефону.
 */

/** «+992921234567» или null, если это не таджикский номер. */
export function normalizeTjPhone(raw: string | null | undefined): string | null {
  let d = String(raw ?? '').replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 10 && d.startsWith('0')) d = d.slice(1) // 0 92 123 45 67 — внутренний формат
  if (d.length === 9) d = `992${d}`
  if (!/^992[1-9]\d{8}$/.test(d)) return null
  return `+${d}`
}

/**
 * Как человек мог записать один и тот же номер: так, как набрал, и в нормальном виде.
 * Вход по телефону ищет аккаунт по любому из этих написаний.
 */
export function phoneLoginVariants(raw: string | null | undefined): string[] {
  const typed = String(raw ?? '').trim()
  const out = new Set<string>()
  if (typed) out.add(typed)
  const e164 = normalizeTjPhone(typed)
  if (e164) {
    out.add(e164)
    out.add(e164.slice(1)) // 992921234567
    out.add(e164.slice(4)) // 921234567
  }
  return [...out]
}

/** «+992•••••4567»: подтверждаем номер, не показывая его целиком (журнал, сообщения об ошибках). */
export function maskPhone(e164: string): string {
  const d = e164.replace(/\D/g, '')
  if (d.length < 7) return '***'
  return `+${d.slice(0, 3)}${'•'.repeat(Math.max(0, d.length - 7))}${d.slice(-4)}`
}
