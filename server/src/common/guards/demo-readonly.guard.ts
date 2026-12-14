import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common'

/**
 * Блокирует любые изменения данных для пользователей демо-учреждения
 * («живое демо» на лендинге). Выполняется ПОСЛЕ JwtAuthGuard, поэтому
 * у нас уже есть req.user с флагом isDemo (из access-токена).
 *
 * GET/HEAD/OPTIONS — разрешены. POST/PUT/PATCH/DELETE — запрещены,
 * кроме выхода и обновления входа (/auth/logout, /auth/refresh). Адрес сверяем БЕЗ строки запроса:
 * иначе приписка «?x=/auth/» открывала запись.
 */
/** Записи, разрешённые демо-пользователю: выход и обновление токена. */
const DEMO_ALLOWED_WRITES = /^(?:\/api)?\/v\d+\/auth\/(?:logout|refresh)\/?$/

@Injectable()
export class DemoReadOnlyGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest()
    const user = req.user
    if (!user?.isDemo) return true

    const method = String(req.method || 'GET').toUpperCase()
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return true
    }

    const path = String(req.originalUrl || req.url || '').split('?')[0].split('#')[0]
    if (DEMO_ALLOWED_WRITES.test(path)) return true

    throw new ForbiddenException(
      'Демо-режим: изменение данных отключено. Зарегистрируйтесь для полного доступа.',
    )
  }
}
