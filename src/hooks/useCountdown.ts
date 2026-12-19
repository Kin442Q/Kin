import { useCallback, useEffect, useState } from 'react'

/**
 * Обратный отсчёт в секундах (пауза перед повторной отправкой письма).
 * `start(n)` запускает отсчёт с n секунд; 0 и меньше — отсчёт сбрасывается.
 * Считает по часам, а не по числу тиков, поэтому не отстаёт в фоновой вкладке.
 */
export function useCountdown() {
  const [endsAt, setEndsAt] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (endsAt === null || endsAt <= Date.now()) return
    const id = setInterval(() => {
      const current = Date.now()
      setNow(current)
      if (current >= endsAt) clearInterval(id)
    }, 1000)
    return () => clearInterval(id)
  }, [endsAt])

  const start = useCallback((seconds: number) => {
    const current = Date.now()
    setNow(current)
    setEndsAt(seconds > 0 ? current + seconds * 1000 : null)
  }, [])

  const seconds = endsAt === null ? 0 : Math.max(0, Math.ceil((endsAt - now) / 1000))
  return { seconds, start }
}
