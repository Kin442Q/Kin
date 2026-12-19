import { describe, it, expect, vi, beforeEach } from 'vitest'
import axios from 'axios'
import { http } from '../api/http'
import { useAuthStore } from '../store/authStore'
import { isForeignToken, reloadIfAccountChanged, tokenUserId, watchAccountChanges } from './sessionGuard'

const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`
const saved = (id: string) => JSON.stringify({ state: { user: { id }, token: jwt(id) }, version: 0 })
const teacher = { id: 'teacher', fullName: 'Учитель', role: 'TEACHER' } as never

describe('sessionGuard: чужой аккаунт в соседней вкладке', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    useAuthStore.setState({ user: teacher, token: jwt('teacher') })
  })

  it('читает владельца токена; демо-токен ничей', () => {
    expect(tokenUserId(jwt('abc'))).toBe('abc')
    expect(tokenUserId('demo-token')).toBeNull()
    expect(isForeignToken(jwt('director'))).toBe(true)
    expect(isForeignToken(jwt('teacher'))).toBe(false)
    expect(isForeignToken('demo-token')).toBe(false)
  })

  it('перезагружает вкладку только когда сохранён другой пользователь', () => {
    const reload = vi.fn()
    expect(reloadIfAccountChanged(saved('teacher'), reload)).toBe(false)
    expect(reloadIfAccountChanged(JSON.stringify({ state: { user: null } }), reload)).toBe(false)
    expect(reloadIfAccountChanged(null, reload)).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    expect(reloadIfAccountChanged(saved('director'), reload)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('слышит вход под другим аккаунтом в соседней вкладке', () => {
    const reload = vi.fn()
    const stop = watchAccountChanges(reload)
    window.dispatchEvent(new StorageEvent('storage', { key: 'kg_data_v4', newValue: saved('director') }))
    expect(reload).not.toHaveBeenCalled()
    window.dispatchEvent(new StorageEvent('storage', { key: 'kg_auth', newValue: saved('director') }))
    expect(reload).toHaveBeenCalledTimes(1)
    stop()
    window.dispatchEvent(new StorageEvent('storage', { key: 'kg_auth', newValue: saved('director') }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('после 401 не берёт чужой токен из общей cookie и не повторяет запрос с ним', async () => {
    const refresh = vi.spyOn(axios, 'post').mockResolvedValue({ data: { data: { accessToken: jwt('director') } } })
    const seen: unknown[] = []
    http.defaults.adapter = async (config) => {
      seen.push(config.headers?.Authorization)
      return Promise.reject({ config, response: { status: 401, data: {}, headers: {}, config }, message: '401' })
    }

    await expect(http.get('/v1/groups')).rejects.toBeTruthy()

    expect(refresh).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([`Bearer ${jwt('teacher')}`])
    expect(useAuthStore.getState().token).not.toBe(jwt('director'))
    expect(useAuthStore.getState().user).toBeNull()
  })
})
