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
 * Один SMS-провайдер. Реальный адаптер (договор, имя отправителя, ключ API — на стороне владельца) добавляется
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

/** Подключённые адаптеры. Реальных пока нет: провайдера для Таджикистана владелец ещё не выбрал. */
const FACTORIES: Record<string, Factory> = {
  capture: captureProvider,
}

/** Провайдер из настроек или null, если SMS не подключены (или имя неизвестно). */
export function createSmsProvider(cfg: SmsConfig): SmsProvider | null {
  const name = (cfg.provider ?? '').trim().toLowerCase()
  if (!name || name === 'none') return null
  return FACTORIES[name]?.(cfg) ?? null
}
