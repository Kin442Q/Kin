/**
 * Вход в браузере один на все вкладки: refresh-cookie и сохранённая сессия общие.
 * Если в соседней вкладке вошли под другим аккаунтом, старая вкладка получала бы
 * чужой токен и показывала, например, учителю все классы директора.
 */
import { useAuthStore } from '../store/authStore'

const AUTH_KEY = 'kg_auth'

/** Кому выдан JWT; null, если это не JWT (демо-токен). */
export function tokenUserId(token: string): string | null {
  try {
    const part = token.split('.')[1]
    const sub = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))).sub
    return typeof sub === 'string' ? sub : null
  } catch {
    return null
  }
}

/** Токен выдан не тому, кто открыт в этой вкладке. */
export function isForeignToken(token: string): boolean {
  const owner = tokenUserId(token)
  const current = useAuthStore.getState().user?.id
  return !!owner && !!current && owner !== current
}

function savedUserId(raw: string | null): string | null {
  try {
    return JSON.parse(raw ?? '')?.state?.user?.id ?? null
  } catch {
    return null
  }
}

/**
 * В браузере сохранён уже другой аккаунт — открываем вкладку заново с главной: она загрузится
 * под ним и сама выберет его стартовую страницу.
 * Выход в соседней вкладке сюда не относится: сохранённого пользователя тогда нет.
 */
export function reloadIfAccountChanged(
  raw: string | null = localStorage.getItem(AUTH_KEY),
  reload: () => void = () => window.location.assign('/'),
): boolean {
  const saved = savedUserId(raw)
  const current = useAuthStore.getState().user?.id
  if (!saved || !current || saved === current) return false
  reload()
  return true
}

/** Следить за входом в соседних вкладках. Возвращает функцию отписки. */
export function watchAccountChanges(reload?: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === AUTH_KEY) reloadIfAccountChanged(e.newValue, reload)
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
