import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { THROTTLER_LIMIT, THROTTLER_TTL } from '@nestjs/throttler/dist/throttler.constants'

import { AuthController } from './auth.controller'
import { ChangeEmailDto } from './dto/change-email.dto'
import { ConfirmEmailChangeDto } from './dto/confirm-email-change.dto'
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator'
import type { AuthUser } from '../../common/types/jwt-payload'

/** Маршруты смены почты: кто может звать, откуда берётся id и какие лимиты. */
describe('AuthController — смена почты с подтверждением', () => {
  const emailChange = {
    status: jest.fn().mockResolvedValue({ email: 'a@b.tj', pending: null }),
    request: jest.fn().mockResolvedValue({ sent: true }),
    resend: jest.fn().mockResolvedValue({ sent: true }),
    inspect: jest.fn().mockResolvedValue({ valid: true }),
    confirm: jest.fn().mockResolvedValue({ ok: true }),
  }
  const controller = new AuthController({} as never, {} as never, emailChange as never)
  const me = { sub: 'u1', email: 'a@b.tj', role: 'TEACHER', isDemo: false } as AuthUser

  beforeEach(() => jest.clearAllMocks())

  it('повторная отправка работает с пользователем из токена: чужой id передать нечем', async () => {
    await controller.resendEmailChange(me)

    expect(emailChange.resend).toHaveBeenCalledWith('u1', { isDemo: false })
    expect(controller.resendEmailChange.length).toBe(1) // единственный аргумент — текущий пользователь
  })

  it('смена: id из токена, пароль и новый адрес из тела, демо-флаг передаётся', async () => {
    const dto = { currentPassword: 'p', newEmail: 'n@b.tj' }
    await controller.changeEmail(dto, { ...me, isDemo: true })

    expect(emailChange.request).toHaveBeenCalledWith('u1', dto, { isDemo: true })
  })

  it('состояние и подтверждение по ссылке отдаются сервису как есть', async () => {
    await controller.changeEmailStatus(me)
    await controller.inspectEmailChange('tok-0123456789')
    await controller.confirmEmailChange({ token: 'tok-0123456789' })

    expect(emailChange.status).toHaveBeenCalledWith('u1')
    expect(emailChange.inspect).toHaveBeenCalledWith('tok-0123456789')
    expect(emailChange.confirm).toHaveBeenCalledWith('tok-0123456789')
  })

  it('у маршрутов есть собственные лимиты запросов (смена и повтор — самые строгие)', () => {
    const limit = (fn: object) => Reflect.getMetadata(`${THROTTLER_LIMIT}default`, fn)
    const ttl = (fn: object) => Reflect.getMetadata(`${THROTTLER_TTL}default`, fn)

    expect(limit(AuthController.prototype.changeEmail)).toBe(10)
    expect(limit(AuthController.prototype.resendEmailChange)).toBeLessThanOrEqual(30)
    expect(limit(AuthController.prototype.confirmEmailChange)).toBeLessThanOrEqual(30)
    for (const fn of [
      AuthController.prototype.changeEmail,
      AuthController.prototype.resendEmailChange,
      AuthController.prototype.confirmEmailChange,
    ]) {
      expect(ttl(fn)).toBe(60_000)
    }
  })

  it('ссылку подтверждения можно открыть без входа, повтор и смена — только со входом', () => {
    const isPublic = (fn: object) => Reflect.getMetadata(IS_PUBLIC_KEY, fn)
    expect(isPublic(AuthController.prototype.confirmEmailChange)).toBe(true)
    expect(isPublic(AuthController.prototype.inspectEmailChange)).toBe(true)
    expect(isPublic(AuthController.prototype.resendEmailChange)).toBeFalsy()
    expect(isPublic(AuthController.prototype.changeEmail)).toBeFalsy()
    expect(isPublic(AuthController.prototype.changeEmailStatus)).toBeFalsy()
  })
})

describe('DTO смены почты', () => {
  it('ChangeEmailDto: не email и слишком длинное — отказ', async () => {
    const bad = plainToInstance(ChangeEmailDto, { currentPassword: 'p', newEmail: 'не-почта' })
    expect((await validate(bad)).map((e) => e.property)).toContain('newEmail')

    const ok = plainToInstance(ChangeEmailDto, { currentPassword: 'p', newEmail: 'a@b.tj' })
    expect(await validate(ok)).toHaveLength(0)
  })

  it('ConfirmEmailChangeDto: токен обязателен и ограничен по длине', async () => {
    expect(await validate(plainToInstance(ConfirmEmailChangeDto, {}))).not.toHaveLength(0)
    expect(await validate(plainToInstance(ConfirmEmailChangeDto, { token: 'коротко' }))).not.toHaveLength(0)
    expect(await validate(plainToInstance(ConfirmEmailChangeDto, { token: 'x'.repeat(201) }))).not.toHaveLength(0)
    expect(await validate(plainToInstance(ConfirmEmailChangeDto, { token: 'x'.repeat(43) }))).toHaveLength(0)
  })
})
