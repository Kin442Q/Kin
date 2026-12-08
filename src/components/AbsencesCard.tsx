import { uiText } from '../i18n/uiText'
import { Card, Space, Tag } from 'antd'
import dayjs from 'dayjs'

import { SP } from './sprout'
import type { AttendanceDay } from '../api/parentApi'

const KINDS = [
  { status: 'ABSENT', color: 'red', label: () => uiText('Отсутствовал') },
  { status: 'SICK', color: 'orange', label: () => uiText('Болел') },
  { status: 'VACATION', color: 'blue', label: () => uiText('Уважительная причина') },
] as const

/**
 * Пропуски для ученика и родителя: сколько и в какие дни. Дни «присутствовал» не показываются;
 * если пропусков нет, ничего не рисует.
 */
export default function AbsencesCard({ items }: { items: AttendanceDay[] | null }) {
  const missed = (items ?? [])
    .filter((i) => i.status !== 'PRESENT')
    .sort((a, b) => b.date.localeCompare(a.date))
  if (missed.length === 0) return null
  // Дни и отдельные уроки считаем раздельно: пропущенный урок — не пропущенный день
  const days = missed.filter((i) => !i.subject)
  const lessons = missed.length - days.length

  return (
    <Card className="glass" bordered={false} title={uiText('Пропуски с начала учебного года')} style={{ marginBottom: 12 }}>
      <Space size={6} wrap style={{ marginBottom: 10 }}>
        {KINDS.map((k) => {
          const count = days.filter((i) => i.status === k.status).length
          return count ? (
            <Tag key={k.status} color={k.color}>
              {k.label()}: {count}
            </Tag>
          ) : null
        })}
        {lessons > 0 && (
          <Tag color="volcano">
            {uiText('Пропущено уроков')}: {lessons}
          </Tag>
        )}
      </Space>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
        {missed.map((i) => {
          const kind = KINDS.find((k) => k.status === i.status) ?? KINDS[0]
          return (
            <div
              key={`${i.date}|${i.subject ?? ''}`}
              data-testid="absence-row"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '8px 12px',
                borderRadius: 12,
                border: `1px solid ${SP.borderSoft}`,
                background: SP.surface,
              }}
            >
              {/* Дата приходит как UTC-полночь: берём только календарную часть */}
              <span style={{ fontWeight: 700, color: SP.text }}>{dayjs(i.date.slice(0, 10)).format('DD.MM.YYYY')}</span>
              <Tag color={i.subject ? 'volcano' : kind.color} style={{ marginInlineEnd: 0 }}>
                {i.subject ? uiText('Урок: {0}', i.subject) : kind.label()}
              </Tag>
            </div>
          )
        })}
      </div>
    </Card>
  )
}
