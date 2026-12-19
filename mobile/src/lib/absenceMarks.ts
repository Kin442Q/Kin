import { uiText } from '../i18n/uiText'
import type { AttendanceStatus } from '../api/attendance'

/** Отметка пропуска в журнале: буква, цвет и подпись (как в веб-журнале). */
export function absenceMark(status: AttendanceStatus | 'LESSON'): { letter: string; color: string; label: string } {
  if (status === 'LESSON') return { letter: 'н', color: '#B8453F', label: uiText('Не был на уроке') }
  if (status === 'SICK') return { letter: 'б', color: '#C77700', label: uiText('Болел') }
  if (status === 'VACATION') return { letter: 'у', color: '#2F73A0', label: uiText('Уважительная причина') }
  return { letter: 'н', color: '#B8453F', label: uiText('Отсутствовал') }
}
