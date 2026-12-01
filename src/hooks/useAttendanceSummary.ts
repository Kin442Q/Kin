import { useEffect, useState } from 'react'
import { http } from '../api'

/** Отметки одного класса за один день. */
export interface AttendanceDaySummary {
  groupId: string
  date: string
  present: number
  total: number
}

interface Params {
  from: string
  to: string
  groupId?: string
}

interface State {
  /** null — ещё грузим, запрос выключен или не удалось загрузить. */
  days: AttendanceDaySummary[] | null
  failed: boolean
}

const EMPTY: State = { days: null, failed: false }

/** Настоящие отметки посещаемости с сервера за период. */
export function useAttendanceSummary({ from, to, groupId }: Params, enabled: boolean): State {
  const key = enabled ? `${from}|${to}|${groupId ?? ''}` : ''
  const [state, setState] = useState<State & { key: string }>({ ...EMPTY, key: '' })

  useEffect(() => {
    if (!key) return
    let cancelled = false
    const load = async () => {
      try {
        const res = await http.get<AttendanceDaySummary[]>('/v1/attendance/summary', {
          params: { from, to, groupId },
        })
        if (!cancelled) setState({ key, days: res.data ?? [], failed: false })
      } catch (e) {
        console.error('[attendance-summary] load failed', e)
        if (!cancelled) setState({ key, days: null, failed: true })
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [key])

  // Цифры прошлого периода не показываем, пока грузится новый.
  return key && state.key === key ? state : EMPTY
}

/** Всего отметок, из них «присутствует»; pct = null, когда никто не отмечен. */
export function sumAttendance(days: AttendanceDaySummary[] | null) {
  let present = 0
  let total = 0
  for (const day of days ?? []) {
    present += day.present
    total += day.total
  }
  return { present, total, pct: total > 0 ? Math.round((present / total) * 100) : null }
}
