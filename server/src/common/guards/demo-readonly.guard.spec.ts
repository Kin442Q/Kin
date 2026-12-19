import { ForbiddenException } from '@nestjs/common'
import type { ExecutionContext } from '@nestjs/common'

import { DemoReadOnlyGuard } from './demo-readonly.guard'

const ctx = (req: Record<string, unknown>) =>
  ({ switchToHttp: () => ({ getRequest: () => req }) }) as unknown as ExecutionContext

const demo = { isDemo: true }

describe('DemoReadOnlyGuard — демо только для чтения', () => {
  const guard = new DemoReadOnlyGuard()

  it('обычный пользователь и запросы без входа проходят', () => {
    expect(guard.canActivate(ctx({ method: 'PATCH', originalUrl: '/api/v1/students/1', user: { isDemo: false } }))).toBe(true)
    expect(guard.canActivate(ctx({ method: 'POST', originalUrl: '/api/v1/auth/login' }))).toBe(true)
  })

  it('демо читает, но не меняет', () => {
    expect(guard.canActivate(ctx({ method: 'GET', originalUrl: '/api/v1/students', user: demo }))).toBe(true)
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(() => guard.canActivate(ctx({ method, originalUrl: '/api/v1/students/1', user: demo }))).toThrow(ForbiddenException)
    }
  })

  it('демо может выйти и обновить вход', () => {
    expect(guard.canActivate(ctx({ method: 'POST', originalUrl: '/api/v1/auth/logout', user: demo }))).toBe(true)
    expect(guard.canActivate(ctx({ method: 'POST', originalUrl: '/api/v1/auth/refresh', user: demo }))).toBe(true)
  })

  it('приписка «/auth/» в строке запроса или в другом месте адреса защиту не обходит', () => {
    expect(() =>
      guard.canActivate(ctx({ method: 'PATCH', originalUrl: '/api/v1/students/x?x=/auth/', user: demo })),
    ).toThrow(ForbiddenException)
    expect(() =>
      guard.canActivate(ctx({ method: 'DELETE', originalUrl: '/api/v1/students/auth/refresh', user: demo })),
    ).toThrow(ForbiddenException)
  })

  it('демо не меняет пароль и почту, не создаёт ссылки через /auth/', () => {
    for (const p of ['change-password', 'change-email', 'set-password', 'student-link']) {
      expect(() => guard.canActivate(ctx({ method: 'POST', originalUrl: `/api/v1/auth/${p}`, user: demo }))).toThrow(
        ForbiddenException,
      )
    }
  })
})
