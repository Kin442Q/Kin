import { appendFile } from 'node:fs/promises'

/**
 * Итог отправки одного SMS. Как и у почты, отправка не бросает исключений: вызывающий код видит причину
 * и выбирает запасной путь (показать человеку, что SMS не ушло).
 */
export type SmsDelivery =
  | { sent: true; id?: string }
  | {
      sent: false
      /** NOT_CONFIGURED — провайдер не подключён; REJECTED — провайдер отказал; NETWORK — не достучались. */
      reason: 'NOT_CONFIGURED' | 'REJECTED' | 'NETWORK'
      /** Сообщение провайдера без секретов, если оно есть. */
      detail?: string
    }

/**
 * Один SMS-провайдер. Адаптер (договор, имя отправителя, ключ API — на стороне владельца) добавляется
 * сюда: реализовать `send` и вписать имя в `FACTORIES`. Остальной код — вход родителя, лимиты, журнал — не меняется.
 */
export interface SmsProvider {
  readonly name: string
  /** `to` — номер вида «+992XXXXXXXXX». Не бросает исключений. */
  send(to: string, text: string): Promise<SmsDelivery>
}

export interface SmsConfig {
  /** SMS_PROVIDER: имя адаптера. Пусто или «none» — SMS выключены. */
  provider?: string
  /** SMS_API_KEY: ключ/пароль провайдера (только в переменных окружения, не в коде). */
  apiKey?: string
  /** SMS_SENDER: имя отправителя, одобренное у провайдера. */
  sender?: string
  /** SMS_ALIAS_ID: числовой номер имени отправителя в кабинете провайдера (нужен ROW SMS). */
  aliasId?: number
  /** SMS_CAPTURE_FILE: куда провайдер «capture» пишет SMS (только для разработки). */
  captureFile?: string
  /** На боевом сервере «capture» запрещён: он хранит текст SMS (с паролем) в файле. */
  production: boolean
}

type Factory = (cfg: SmsConfig) => SmsProvider | null

/**
 * Для разработки и живых прогонов: вместо отправки дописывает строку JSON в файл. Включается явно
 * (SMS_PROVIDER=capture + SMS_CAPTURE_FILE) и отказывает, когда NODE_ENV=production.
 */
function captureProvider(cfg: SmsConfig): SmsProvider | null {
  if (cfg.production || !cfg.captureFile) return null
  const file = cfg.captureFile
  return {
    name: 'capture',
    async send(to, text) {
      try {
        await appendFile(file, `${JSON.stringify({ to, text, at: new Date().toISOString() })}\n`)
        return { sent: true }
      } catch {
        return { sent: false, reason: 'NETWORK' }
      }
    },
  }
}

/** Адрес отправки одного сообщения у ROW SMS (portal-sms-service.row.tj). */
export const ROWSMS_URL = 'https://portal-sms-service.row.tj/api/Messages/sendIntegratedMessage'
/** Сколько ждём ответ провайдера. Дольше не ждём и НЕ повторяем: повтор мог бы отправить SMS с паролем дважды. */
export const ROWSMS_TIMEOUT_MS = 10_000

/** Тело ответа ROW SMS (разбирается без доверия: любое поле может отсутствовать). */
interface RowSmsReply {
  messageId?: unknown
  Message?: unknown
  message?: unknown
}

/** Сообщение оператора для людей: без управляющих знаков и без самого токена, не длиннее 200 знаков. */
function safeDetail(raw: unknown, secret: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  const clean = raw
    .split(secret)
    .join('***')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clean ? clean.slice(0, 200) : undefined
}

/**
 * ROW SMS (Таджикистан): POST sendIntegratedMessage с токеном организации в `Authorization: Bearer`.
 *   тело: { phone: «992XXXXXXXXX» (цифры, без «+»), mess, alias, aliasId, serviceName, telegramId: 0 }
 *   200 — принято, в JSON `messageId`; 400 — отказ оператора, причина в поле `Message` (например, не хватает баланса);
 *   401/403 — токен недействителен или истёк.
 * Настройки: SMS_PROVIDER=rowsms, SMS_API_KEY (токен), SMS_SENDER (имя отправителя: и alias, и serviceName),
 * SMS_ALIAS_ID. Нет любого из трёх — адаптера нет, SMS выключены.
 * Токен и текст SMS (в нём временный пароль) нигде не пишем: ни в журнал, ни в detail. Запрос не повторяем.
 */
function rowSmsProvider(cfg: SmsConfig): SmsProvider | null {
  const token = cfg.apiKey?.trim()
  const sender = cfg.sender?.trim()
  const aliasId = cfg.aliasId
  if (!token || !sender || typeof aliasId !== 'number' || !Number.isInteger(aliasId) || aliasId <= 0) return null
  return {
    name: 'rowsms',
    async send(to, text) {
      const phone = to.replace(/\D/g, '')
      if (!phone) return { sent: false, reason: 'REJECTED', detail: 'Не указан номер телефона' }
      let res: Response
      try {
        res = await fetch(ROWSMS_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone, mess: text, alias: sender, aliasId, serviceName: sender, telegramId: 0 }),
          signal: AbortSignal.timeout(ROWSMS_TIMEOUT_MS),
        })
      } catch {
        // сеть, DNS, таймаут: текст ошибки не берём (в нём бывают адреса и заголовки)
        return { sent: false, reason: 'NETWORK' }
      }
      let body: RowSmsReply | null = null
      try {
        const parsed: unknown = await res.json()
        body = parsed && typeof parsed === 'object' ? (parsed as RowSmsReply) : null
      } catch {
        body = null
      }
      const operatorMessage = safeDetail(body?.Message ?? body?.message, token)

      if (res.status === 401 || res.status === 403) {
        return { sent: false, reason: 'REJECTED', detail: 'Токен SMS-провайдера недействителен или истёк' }
      }
      if (res.status === 429 || res.status >= 500) {
        return { sent: false, reason: 'NETWORK', detail: operatorMessage }
      }
      if (!res.ok) {
        return { sent: false, reason: 'REJECTED', detail: operatorMessage ?? `Ответ провайдера: HTTP ${res.status}` }
      }
      const id = body?.messageId
      if (typeof id === 'string' || typeof id === 'number') return { sent: true, id: String(id) }
      // 200 без messageId, но с текстом ошибки — это отказ, а не успех
      if (operatorMessage) return { sent: false, reason: 'REJECTED', detail: operatorMessage }
      return { sent: true }
    },
  }
}

/** Подключённые адаптеры. */
const FACTORIES: Record<string, Factory> = {
  capture: captureProvider,
  rowsms: rowSmsProvider,
}

/** Провайдер из настроек или null, если SMS не подключены (или имя неизвестно). */
export function createSmsProvider(cfg: SmsConfig): SmsProvider | null {
  const name = (cfg.provider ?? '').trim().toLowerCase()
  if (!name || name === 'none') return null
  return FACTORIES[name]?.(cfg) ?? null
}
