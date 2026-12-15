import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { positiveInt } from '../../config/configuration'
import { createSmsProvider, ROWSMS_TIMEOUT_MS, ROWSMS_URL, type SmsConfig } from './sms-provider'
import { SmsService } from './sms.service'

// Настоящий токен и настоящие запросы к провайдеру в тестах не используются: fetch подменён.
const TOKEN = 'test-token-not-a-real-secret-123'
const TEXT = 'Maktabi man. Login: +992921234567 Parol: k7m2p9qx. Posle vhoda smenite parol.'

const base: SmsConfig = { provider: 'rowsms', apiKey: TOKEN, sender: 'Maktabi Man', aliasId: 83, production: true }

const json = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('ROW SMS: адаптер rowsms', () => {
  const realFetch = global.fetch
  let fetchMock: jest.Mock

  beforeEach(() => {
    fetchMock = jest.fn()
    global.fetch = fetchMock as unknown as typeof fetch
  })
  afterEach(() => {
    global.fetch = realFetch
    jest.restoreAllMocks()
  })

  const provider = () => createSmsProvider(base)!
  /** Результат не должен содержать ни токен, ни текст SMS (в нём временный пароль). */
  const expectNoSecrets = (result: unknown) => {
    const s = JSON.stringify(result)
    expect(s).not.toContain(TOKEN)
    expect(s).not.toContain('k7m2p9qx')
  }

  describe('подключение', () => {
    it('все три настройки есть — адаптер создан, имя в любом регистре', () => {
      expect(createSmsProvider(base)?.name).toBe('rowsms')
      expect(createSmsProvider({ ...base, provider: ' RowSMS ' })?.name).toBe('rowsms')
    })

    it.each([
      ['нет токена', { apiKey: undefined }],
      ['пустой токен', { apiKey: '   ' }],
      ['нет имени отправителя', { sender: undefined }],
      ['пустое имя отправителя', { sender: ' ' }],
      ['нет SMS_ALIAS_ID', { aliasId: undefined }],
      ['SMS_ALIAS_ID = 0', { aliasId: 0 }],
      ['SMS_ALIAS_ID отрицательный', { aliasId: -5 }],
      ['SMS_ALIAS_ID дробный', { aliasId: 1.5 }],
      ['SMS_ALIAS_ID не число', { aliasId: Number.NaN }],
    ])('%s — адаптера нет (SMS пока не подключены), запросов нет', (_name, patch) => {
      expect(createSmsProvider({ ...base, ...patch } as SmsConfig)).toBeNull()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('в SmsService: настроен — подключён, не хватает SMS_ALIAS_ID — «не подключены»', async () => {
      const cfg = (sms: Record<string, unknown>) => ({ get: (k: string) => (k === 'sms' ? sms : undefined) }) as unknown as ConfigService
      expect(new SmsService(cfg({ ...base })).isConfigured()).toBe(true)
      const off = new SmsService(cfg({ ...base, aliasId: undefined }))
      expect(off.isConfigured()).toBe(false)
      expect(await off.sendOne('+992921234567', TEXT)).toEqual({ sent: false, reason: 'NOT_CONFIGURED' })
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  describe('форма запроса', () => {
    it('POST на sendIntegratedMessage: токен в Authorization, телефон без «+», имя отправителя в alias и serviceName', async () => {
      fetchMock.mockResolvedValue(json(200, { messageId: 777, extraId: 'x' }))
      await provider().send('+992921234567', TEXT)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe('https://portal-sms-service.row.tj/api/Messages/sendIntegratedMessage')
      expect(url).toBe(ROWSMS_URL)
      expect(init.method).toBe('POST')
      expect(init.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' })
      expect(JSON.parse(init.body)).toEqual({
        phone: '992921234567',
        mess: TEXT,
        alias: 'Maktabi Man',
        aliasId: 83,
        serviceName: 'Maktabi Man',
        telegramId: 0,
      })
    })

    it('текст по-русски (кириллица) уходит оператору без искажений', async () => {
      const ru = 'Мактаби ман. Логин: +992921234567, пароль: k7m2p9qx. После входа смените пароль.'
      fetchMock.mockResolvedValue(json(200, { messageId: 5 }))
      await provider().send('+992921234567', ru)
      const [, init] = fetchMock.mock.calls[0]
      expect(JSON.parse(init.body).mess).toBe(ru)
    })

    it('aliasId уходит числом, а не строкой; пробелы вокруг токена и имени срезаются', async () => {
      fetchMock.mockResolvedValue(json(200, { messageId: 1 }))
      await createSmsProvider({ ...base, apiKey: `  ${TOKEN}  `, sender: '  Maktabi Man ' })!.send('+992921234567', 'x')
      const [, init] = fetchMock.mock.calls[0]
      const body = JSON.parse(init.body)
      expect(typeof body.aliasId).toBe('number')
      expect(body.alias).toBe('Maktabi Man')
      expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`)
    })

    it('у запроса есть ограничение по времени (около 10 секунд)', async () => {
      fetchMock.mockResolvedValue(json(200, { messageId: 1 }))
      const timeout = jest.spyOn(AbortSignal, 'timeout')
      await provider().send('+992921234567', 'x')
      expect(timeout).toHaveBeenCalledWith(ROWSMS_TIMEOUT_MS)
      expect(ROWSMS_TIMEOUT_MS).toBe(10_000)
      expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
    })

    it('номер из одних лишних знаков — отказ без запроса', async () => {
      expect(await provider().send('+', 'x')).toMatchObject({ sent: false, reason: 'REJECTED' })
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  describe('ответы провайдера', () => {
    it('200: отправлено, id — messageId (число приходит строкой)', async () => {
      fetchMock.mockResolvedValue(json(200, { messageId: 12345, extraId: 'abc' }))
      expect(await provider().send('+992921234567', TEXT)).toEqual({ sent: true, id: '12345' })
    })

    it('200: messageId строкой', async () => {
      fetchMock.mockResolvedValue(json(200, { messageId: 'm-1', extraId: 'abc' }))
      expect(await provider().send('+992921234567', TEXT)).toEqual({ sent: true, id: 'm-1' })
    })

    it('200 без messageId и без текста ошибки — отправлено, id нет', async () => {
      fetchMock.mockResolvedValue(json(200, {}))
      expect(await provider().send('+992921234567', TEXT)).toEqual({ sent: true })
      fetchMock.mockResolvedValue(json(200, 'не json'))
      expect(await provider().send('+992921234567', TEXT)).toEqual({ sent: true })
    })

    it('200, но в теле только текст ошибки — это отказ, а не успех', async () => {
      fetchMock.mockResolvedValue(json(200, { Message: 'Номер в чёрном списке' }))
      expect(await provider().send('+992921234567', TEXT)).toEqual({ sent: false, reason: 'REJECTED', detail: 'Номер в чёрном списке' })
    })

    it('400: REJECTED, detail — поле Message оператора (например, мало баланса)', async () => {
      fetchMock.mockResolvedValue(json(400, { Message: 'Недостаточно средств на балансе' }))
      expect(await provider().send('+992921234567', TEXT)).toEqual({
        sent: false,
        reason: 'REJECTED',
        detail: 'Недостаточно средств на балансе',
      })
    })

    it('400 без разбираемого тела — REJECTED с кодом HTTP', async () => {
      fetchMock.mockResolvedValue(new Response('<html>Bad</html>', { status: 400 }))
      expect(await provider().send('+992921234567', TEXT)).toEqual({ sent: false, reason: 'REJECTED', detail: 'Ответ провайдера: HTTP 400' })
    })

    it('сообщение оператора очищается: токен заменён, управляющие знаки убраны, длина ограничена', async () => {
      fetchMock.mockResolvedValue(json(400, { Message: `Плохой токен ${TOKEN}\n\tи ${'x'.repeat(500)}` }))
      const r = await provider().send('+992921234567', TEXT)
      expect(r).toMatchObject({ sent: false, reason: 'REJECTED' })
      const detail = (r as { detail: string }).detail
      expect(detail).not.toContain(TOKEN)
      expect(detail).toContain('***')
      expect(detail).not.toMatch(/[\n\t]/)
      expect(detail.length).toBeLessThanOrEqual(200)
      expectNoSecrets(r)
    })

    it.each([401, 403])('%i: REJECTED с понятным «токен недействителен или истёк», без текста оператора', async (status) => {
      fetchMock.mockResolvedValue(json(status, { Message: `Bearer ${TOKEN} отклонён` }))
      const r = await provider().send('+992921234567', TEXT)
      expect(r).toEqual({ sent: false, reason: 'REJECTED', detail: 'Токен SMS-провайдера недействителен или истёк' })
      expectNoSecrets(r)
    })

    it.each([429, 500, 502, 503])('%i: провайдер временно недоступен — NETWORK (можно попробовать позже)', async (status) => {
      fetchMock.mockResolvedValue(json(status, {}))
      expect(await provider().send('+992921234567', TEXT)).toMatchObject({ sent: false, reason: 'NETWORK' })
    })

    it('прочие 4xx — REJECTED', async () => {
      fetchMock.mockResolvedValue(json(404, {}))
      expect(await provider().send('+992921234567', TEXT)).toEqual({ sent: false, reason: 'REJECTED', detail: 'Ответ провайдера: HTTP 404' })
    })
  })

  describe('сбои сети', () => {
    it('нет связи: NETWORK, текст ошибки (в нём бывают адреса и заголовки) наружу не идёт', async () => {
      fetchMock.mockRejectedValue(Object.assign(new TypeError('fetch failed'), { cause: { message: `Bearer ${TOKEN}` } }))
      const r = await provider().send('+992921234567', TEXT)
      expect(r).toEqual({ sent: false, reason: 'NETWORK' })
      expectNoSecrets(r)
    })

    it('таймаут: NETWORK', async () => {
      fetchMock.mockRejectedValue(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
      expect(await provider().send('+992921234567', TEXT)).toEqual({ sent: false, reason: 'NETWORK' })
    })

    it('сбой не повторяется автоматически: ровно один запрос (иначе SMS с паролем могло бы уйти дважды)', async () => {
      for (const reply of [() => Promise.reject(new TypeError('fetch failed')), () => Promise.resolve(json(500, {})), () => Promise.resolve(json(400, { Message: 'x' }))]) {
        fetchMock.mockReset()
        fetchMock.mockImplementation(reply)
        await provider().send('+992921234567', TEXT)
        expect(fetchMock).toHaveBeenCalledTimes(1)
      }
    })

    it('в журнал сервера идёт причина оператора, но без номеров телефона', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      fetchMock.mockResolvedValue(json(400, { Message: 'Номер 992921234567 в чёрном списке, баланс 0' }))
      const service = new SmsService({ get: (k: string) => (k === 'sms' ? { ...base } : undefined) } as unknown as ConfigService)
      const r = await service.sendOne('+992921234567', TEXT)
      expect(r).toMatchObject({ sent: false, reason: 'REJECTED' })
      const line = String(warn.mock.calls[0][0])
      expect(line).toContain('REJECTED')
      expect(line).toContain('в чёрном списке')
      expect(line).not.toContain('992921234567')
      expect(line).not.toContain(TOKEN)
    })

    it('токен и текст SMS нигде не пишутся: ни в console, ни в Logger', async () => {
      const spies = [
        ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined)),
        ...(['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined)),
      ]
      fetchMock.mockResolvedValueOnce(json(200, { messageId: 1 }))
      fetchMock.mockResolvedValueOnce(json(401, {}))
      fetchMock.mockRejectedValueOnce(new Error(`boom ${TOKEN}`))
      const service = new SmsService({ get: (k: string) => (k === 'sms' ? { ...base } : undefined) } as unknown as ConfigService)
      await service.sendOne('+992921234567', TEXT)
      await service.sendOne('+992921234567', TEXT)
      await service.sendOne('+992921234567', TEXT)
      const written = JSON.stringify(spies.flatMap((s) => s.mock.calls))
      expect(written).not.toContain(TOKEN)
      expect(written).not.toContain('k7m2p9qx')
      // а предупреждения о причине (без токена и текста) всё же пишутся
      expect(written).toContain('REJECTED')
    })
  })
})

describe('SMS_ALIAS_ID: positiveInt', () => {
  it('целое число больше нуля — число', () => {
    expect(positiveInt('83')).toBe(83)
    expect(positiveInt(' 83 ')).toBe(83)
  })

  it.each([undefined, '', '   ', 'abc', '0', '-1', '1.5', '83abc', '8 3', '1e3', '99999999999999999999'])('«%s» — не задано', (raw) => {
    expect(positiveInt(raw as string | undefined)).toBeUndefined()
  })
})
