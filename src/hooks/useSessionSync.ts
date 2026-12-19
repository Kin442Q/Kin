import { useEffect } from 'react'
import { http } from '../api/http'
import { useAuthStore } from '../store/authStore'
import { watchAccountChanges } from '../lib/sessionGuard'

/**
 * Освежает данные сессии из /auth/me при старте приложения: включённые
 * разделы и учреждение. Нужно, потому что user лежит в localStorage — без
 * этого старая сессия не узнала бы о разделах, а изменения владельца
 * платформы (включил/выключил раздел) дошли бы только после повторного входа.
 *
 * Ошибки глушим: если сеть недоступна, работаем с тем, что сохранено.
 */
export function useSessionSync() {
  const userId = useAuthStore((s) => s.user?.id)
  const token = useAuthStore((s) => s.token)
  const updateUser = useAuthStore((s) => s.updateUser)

  // вошли под другим аккаунтом в соседней вкладке — перезагружаем эту
  useEffect(() => watchAccountChanges(), [])

  useEffect(() => {
    if (!userId || !token) return
    let cancelled = false
    http
      .get('/v1/auth/me')
      .then((r) => {
        if (cancelled) return
        const me = r.data
        updateUser({
          features: me?.features,
          institution: me?.institution ?? null,
          homeroomGroups: me?.homeroomGroups ?? [],
          mustChangePassword: !!me?.mustChangePassword,
          // логин мог смениться по ссылке из письма в другом окне или на другом устройстве
          ...(typeof me?.email === 'string' && me.email ? { email: me.email } : {}),
        })
      })
      .catch(() => {
        /* работаем с сохранённым состоянием */
      })
    return () => {
      cancelled = true
    }
  }, [userId, token, updateUser])
}
