import { HttpException, HttpStatus } from '@nestjs/common'

import { HttpExceptionFilter } from './http-exception.filter'

function run(exception: HttpException) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), setHeader: jest.fn() }
  const host = {
    switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ method: 'POST', url: '/api/v1/x', headers: {} }) }),
  }
  new HttpExceptionFilter().catch(exception, host as never)
  return { res, body: res.json.mock.calls[0][0] as Record<string, unknown> }
}

describe('HttpExceptionFilter', () => {
  it('обычная ошибка: статус, путь и сообщение, без лишних полей', () => {
    const { res, body } = run(new HttpException('Нельзя', HttpStatus.BAD_REQUEST))

    expect(res.status).toHaveBeenCalledWith(400)
    expect(body).toMatchObject({ statusCode: 400, message: 'Нельзя' })
    expect(body).not.toHaveProperty('retryAfter')
    expect(res.setHeader).not.toHaveBeenCalled()
  })

  it('код ошибки доходит до клиента', () => {
    const { body } = run(new HttpException({ message: 'Раздел выключен', code: 'FEATURE_DISABLED' }, HttpStatus.FORBIDDEN))
    expect(body).toMatchObject({ code: 'FEATURE_DISABLED' })
  })

  it('429 с паузой: retryAfter в теле и заголовок Retry-After', () => {
    const { res, body } = run(
      new HttpException({ message: 'Подождите 42 сек.', code: 'RESEND_TOO_SOON', retryAfter: 42 }, HttpStatus.TOO_MANY_REQUESTS),
    )

    expect(res.status).toHaveBeenCalledWith(429)
    expect(body).toMatchObject({ code: 'RESEND_TOO_SOON', retryAfter: 42, message: 'Подождите 42 сек.' })
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '42')
  })

  it('мусорный retryAfter (не число, ноль, дробь) игнорируется', () => {
    for (const bad of ['abc', 0, -5, 1.5]) {
      const { res, body } = run(new HttpException({ message: 'x', retryAfter: bad }, HttpStatus.TOO_MANY_REQUESTS))
      expect(body).not.toHaveProperty('retryAfter')
      expect(res.setHeader).not.toHaveBeenCalled()
    }
  })
})
