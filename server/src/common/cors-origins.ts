/**
 * Какие сайты имеют право обращаться к API из браузера (CORS) и присылать cookie.
 *
 * Только точные адреса: из переменной CORS_ORIGIN (через запятую), из APP_URL и адрес самого сайта.
 * Шаблоны вроде `*.github.io` или `*.pages.dev` НЕ допускаются: любой человек может бесплатно завести
 * страницу на таком хостинге, и тогда она сможет забрать вход у зашедшего на неё директора или учителя.
 */

/** Адрес сайта по умолчанию (на него же ведут ссылки из писем). */
const DEFAULT_WEB_ORIGINS = ['https://tahlilgar.cyou', 'https://www.tahlilgar.cyou']

const LOCALHOST_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/

/** Приводит адрес к виду `схема://хост[:порт]` без пути и завершающего слеша. */
export function toOrigin(value: string | undefined | null): string | null {
  const raw = (value ?? '').trim()
  if (!raw || raw === '*' || raw.includes('*')) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return u.origin
  } catch {
    return null
  }
}

/** Полный список разрешённых адресов сайта (без localhost). */
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const out = new Set<string>(DEFAULT_WEB_ORIGINS)
  for (const part of (env.CORS_ORIGIN ?? '').split(',')) {
    const o = toOrigin(part)
    if (o) out.add(o)
  }
  const app = toOrigin(env.APP_URL)
  if (app) out.add(app)
  return [...out]
}

/**
 * Можно ли этому адресу браузерной страницы работать с API.
 * Запрос без заголовка Origin (приложение, curl, сервер-сервер) к CORS не относится.
 */
export function isOriginAllowed(origin: string | undefined | null, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!origin) return true
  const o = toOrigin(origin)
  if (!o) return false
  if (allowedOrigins(env).includes(o)) return true
  // Локальная разработка — только вне боевого режима.
  return env.NODE_ENV !== 'production' && LOCALHOST_RE.test(o)
}

/** Обратный вызов для `enableCors` / socket.io: чужой адрес просто не получает разрешения (без ошибки 500). */
export function corsOriginCallback(
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
): void {
  callback(null, isOriginAllowed(origin))
}

/** Две части адреса «сайт» (последние две метки хоста): `api.tahlilgar.cyou` и `tahlilgar.cyou` — один сайт. */
function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/:\d+$/, '')
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':')) return h // IP-адрес
  return h.split('.').slice(-2).join('.')
}

/**
 * Режим SameSite для cookie с refresh-токеном.
 * Если сайт и API на одном домене (tahlilgar.cyou и api.tahlilgar.cyou), то `lax`: браузер вообще не отправит
 * cookie с чужих страниц. `none` остаётся только для случая, когда сайт и API на разных доменах.
 */
export function refreshCookieSameSite(
  origin: string | undefined,
  requestHost: string | undefined,
  isProd: boolean,
): 'lax' | 'none' {
  if (!isProd) return 'lax'
  const o = toOrigin(origin)
  if (!o || !requestHost) return 'lax'
  try {
    return siteOf(new URL(o).host) === siteOf(requestHost) ? 'lax' : 'none'
  } catch {
    return 'lax'
  }
}
