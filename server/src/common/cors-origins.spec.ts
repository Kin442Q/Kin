import { allowedOrigins, corsOriginCallback, isOriginAllowed, refreshCookieSameSite, toOrigin } from './cors-origins'

const prod = { NODE_ENV: 'production' } as NodeJS.ProcessEnv

describe('CORS: только точные адреса', () => {
  it('сайт школы разрешён по умолчанию, чужой хостинг с масками — нет', () => {
    expect(isOriginAllowed('https://tahlilgar.cyou', prod)).toBe(true)
    expect(isOriginAllowed('https://www.tahlilgar.cyou', prod)).toBe(true)
    expect(isOriginAllowed('https://evil.github.io', prod)).toBe(false)
    expect(isOriginAllowed('https://evil.pages.dev', prod)).toBe(false)
    expect(isOriginAllowed('https://tahlilgar.cyou.evil.com', prod)).toBe(false)
    expect(isOriginAllowed('http://tahlilgar.cyou', prod)).toBe(false)
  })

  it('маска или * в CORS_ORIGIN не открывает ничего', () => {
    const env = { ...prod, CORS_ORIGIN: '*, https://*.github.io, https://*.pages.dev' }
    expect(allowedOrigins(env).sort()).toEqual(['https://tahlilgar.cyou', 'https://www.tahlilgar.cyou'])
    expect(isOriginAllowed('https://anything.github.io', env)).toBe(false)
  })

  it('точные адреса из CORS_ORIGIN и APP_URL добавляются, путь и слеш отбрасываются', () => {
    const env = { ...prod, CORS_ORIGIN: 'https://school.example.tj/, https://b.example.tj:8443/path', APP_URL: 'https://app.example.tj' }
    expect(isOriginAllowed('https://school.example.tj', env)).toBe(true)
    expect(isOriginAllowed('https://b.example.tj:8443', env)).toBe(true)
    expect(isOriginAllowed('https://app.example.tj', env)).toBe(true)
    expect(isOriginAllowed('https://c.example.tj', env)).toBe(false)
  })

  it('localhost — только вне боевого режима', () => {
    expect(isOriginAllowed('http://localhost:5173', { NODE_ENV: 'development' } as NodeJS.ProcessEnv)).toBe(true)
    expect(isOriginAllowed('http://localhost:5173', prod)).toBe(false)
    expect(isOriginAllowed('http://127.0.0.1:5199', prod)).toBe(false)
  })

  it('запрос без Origin (приложение, сервер) проходит; мусор в Origin — нет', () => {
    expect(isOriginAllowed(undefined, prod)).toBe(true)
    expect(isOriginAllowed('null', prod)).toBe(false)
    expect(isOriginAllowed('javascript:alert(1)', prod)).toBe(false)
    expect(toOrigin('ftp://x.tj')).toBeNull()
  })

  it('чужой адрес получает отказ без ошибки сервера', () => {
    const cb = jest.fn()
    corsOriginCallback('https://evil.example', cb)
    expect(cb).toHaveBeenCalledWith(null, false)
  })
})

describe('SameSite для cookie входа', () => {
  it('сайт и API на одном домене — lax, на разных — none, не в боевом режиме — lax', () => {
    expect(refreshCookieSameSite('https://tahlilgar.cyou', 'api.tahlilgar.cyou', true)).toBe('lax')
    expect(refreshCookieSameSite('https://school.example.tj', 'api.tahlilgar.cyou', true)).toBe('none')
    expect(refreshCookieSameSite('https://school.example.tj', 'api.tahlilgar.cyou', false)).toBe('lax')
    expect(refreshCookieSameSite(undefined, 'api.tahlilgar.cyou', true)).toBe('lax')
  })
})
