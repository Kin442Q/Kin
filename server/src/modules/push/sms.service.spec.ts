import { ConfigService } from '@nestjs/config'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SmsService } from './sms.service'
import { createSmsProvider } from './sms-provider'

const cfg = (sms: Record<string, unknown>) => ({ get: (k: string) => (k === 'sms' ? sms : undefined) }) as unknown as ConfigService

describe('SmsService', () => {
  it('по умолчанию SMS не подключены: ничего не отправляет и говорит почему', async () => {
    const s = new SmsService(cfg({ production: false }))
    expect(s.isConfigured()).toBe(false)
    expect(await s.sendOne('+992921234567', 'x')).toEqual({ sent: false, reason: 'NOT_CONFIGURED' })
  })

  it('без настроек вообще (старые тесты вызывающих сервисов) — то же самое', async () => {
    const s = new SmsService()
    expect(s.isConfigured()).toBe(false)
    expect(await s.sendOne('+992921234567', 'x')).toEqual({ sent: false, reason: 'NOT_CONFIGURED' })
  })

  it('неизвестный провайдер — SMS выключены, а не падение', async () => {
    const s = new SmsService(cfg({ provider: 'unknown-gateway', apiKey: 'k', production: false }))
    expect(s.isConfigured()).toBe(false)
  })

  it('SMS об отсутствии остаются выключенными, даже когда провайдер подключён', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sms-'))
    try {
      const file = join(dir, 'out.jsonl')
      const s = new SmsService(cfg({ provider: 'capture', captureFile: file, production: false }))
      expect(s.isConfigured()).toBe(true)
      expect(await s.send(['+992921234567'], 'Али отсутствует')).toEqual({ sent: 0, skipped: 'attendance-sms-disabled' })
      await expect(readFile(file, 'utf8')).rejects.toThrow() // файл не создан: ничего не уходило
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('провайдер бросил исключение — это NETWORK, а не падение запроса', async () => {
    const s = new SmsService(cfg({ production: false }))
    ;(s as unknown as { provider: unknown }).provider = {
      name: 'boom',
      send: async () => {
        throw new Error('secret-token-in-message')
      },
    }
    expect(await s.sendOne('+992921234567', 'x')).toEqual({ sent: false, reason: 'NETWORK' })
  })
})

describe('createSmsProvider', () => {
  it('пусто и «none» — нет провайдера', () => {
    expect(createSmsProvider({ production: false })).toBeNull()
    expect(createSmsProvider({ provider: 'none', production: false })).toBeNull()
    expect(createSmsProvider({ provider: '  ', production: false })).toBeNull()
  })

  it('«capture» нужен файл и запрещён на боевом сервере', () => {
    expect(createSmsProvider({ provider: 'capture', production: false })).toBeNull()
    expect(createSmsProvider({ provider: 'capture', captureFile: 'x.jsonl', production: true })).toBeNull()
    expect(createSmsProvider({ provider: 'capture', captureFile: 'x.jsonl', production: false })?.name).toBe('capture')
  })

  it('«capture» дописывает строку в файл', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sms-'))
    try {
      const file = join(dir, 'out.jsonl')
      const p = createSmsProvider({ provider: 'capture', captureFile: file, production: false })!
      expect(await p.send('+992921234567', 'привет')).toEqual({ sent: true })
      const row = JSON.parse((await readFile(file, 'utf8')).trim())
      expect(row).toMatchObject({ to: '+992921234567', text: 'привет' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
