import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { createSmsProvider, type SmsDelivery, type SmsProvider } from './sms-provider'

export type { SmsDelivery, SmsProvider } from './sms-provider'

/**
 * SMS родителям.
 *
 * Провайдер задаётся переменными окружения (`SMS_PROVIDER`, `SMS_API_KEY`, `SMS_SENDER`); по умолчанию их нет,
 * и SMS не отправляются: у платформы пока нет договора с SMS-оператором Таджикистана. Когда владелец выберет
 * провайдера, достаточно добавить адаптер в `sms-provider.ts`: вызывающий код менять не придётся.
 *
 * Что понадобится от владельца: провайдер с API для Таджикистана, договор, одобренное имя отправителя
 * и ключ API (кладутся в переменные окружения сервера, не в код).
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name)
  private readonly provider: SmsProvider | null

  constructor(@Optional() config?: ConfigService) {
    const cfg = config?.get<{
      provider?: string
      apiKey?: string
      sender?: string
      captureFile?: string
      production?: boolean
    }>('sms')
    this.provider = cfg
      ? createSmsProvider({
          provider: cfg.provider,
          apiKey: cfg.apiKey,
          sender: cfg.sender,
          captureFile: cfg.captureFile,
          production: !!cfg.production,
        })
      : null
    if (cfg?.provider && !this.provider && cfg.provider.toLowerCase() !== 'none') {
      this.logger.warn(`SMS_PROVIDER=${cfg.provider}: такого адаптера нет или он не настроен, SMS выключены`)
    }
  }

  /** Подключён ли провайдер. Без него SMS не уходят. */
  isConfigured(): boolean {
    return this.provider !== null
  }

  /**
   * Отправить одно SMS (`phone` — «+992XXXXXXXXX»). Не бросает исключений: причину отказа возвращает.
   * Ни текст, ни номер в журнал не пишем: в тексте может быть пароль.
   */
  async sendOne(phone: string, text: string): Promise<SmsDelivery> {
    if (!this.provider) return { sent: false, reason: 'NOT_CONFIGURED' }
    try {
      const result = await this.provider.send(phone, text)
      if (!result.sent) this.logger.warn(`SMS не отправлено (${this.provider.name}): ${result.reason}`)
      return result
    } catch (e) {
      this.logger.warn(`SMS не отправлено (${this.provider.name}): ${e instanceof Error ? e.name : 'ошибка'}`)
      return { sent: false, reason: 'NETWORK' }
    }
  }

  /**
   * SMS об отсутствии ученика (см. attendance-notice.processor). Остаётся выключенной даже при подключённом
   * провайдере: текст об отсутствии длинный, кириллицей, и каждое такое SMS стоит денег — это отдельное решение
   * владельца. Сейчас уходят только SMS с доступом родителю (`sendOne`).
   */
  async send(
    phones: string[],
    text: string,
  ): Promise<{ sent: number; skipped: 'attendance-sms-disabled' }> {
    if (phones.length) {
      this.logger.debug(`SMS об отсутствии не отправлено (выключены): ${phones.length} номер(ов), ${text.length} символов`)
    }
    return { sent: 0, skipped: 'attendance-sms-disabled' }
  }
}
