import { scrubUrl } from './log-scrub'

describe('scrubUrl — токены не попадают в журнал', () => {
  it('прячет токены в пути известных маршрутов', () => {
    expect(scrubUrl('/api/v1/auth/password-token/AbC123secretToken')).toBe('/api/v1/auth/password-token/[hidden]')
    expect(scrubUrl('/api/v1/auth/change-email/confirm/AbC123secretToken?x=1')).toBe(
      '/api/v1/auth/change-email/confirm/[hidden]?x=1',
    )
    expect(scrubUrl('/api/v1/files/dl/eyJhbGciOi.payload.sig')).toBe('/api/v1/files/dl/[hidden]')
  })

  it('прячет токены в строке запроса', () => {
    expect(scrubUrl('/api/v1/x?month=2026-12&token=SECRET&page=2')).toBe('/api/v1/x?month=2026-12&token=[hidden]&page=2')
    expect(scrubUrl('/x?access_token=SECRET')).toBe('/x?access_token=[hidden]')
  })

  it('обычные адреса не меняются', () => {
    expect(scrubUrl('/api/v1/students/cm3xabc?month=2026-12')).toBe('/api/v1/students/cm3xabc?month=2026-12')
    expect(scrubUrl('')).toBe('')
    expect(scrubUrl(undefined)).toBe('')
  })
})
