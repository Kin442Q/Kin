import { Empty } from 'antd'

import { uiText } from '../../i18n/uiText'
import { SP } from '../../components/sprout'
import { COMPARE_LIMIT, type CompareItem } from './charts'
import { pct } from './shared'

/* ============================================================
   Сравнение школ, районов или областей списком: у каждого места три полоски
   (посещаемость, качество знаний, успеваемость). Там, где данных нет, вместо
   пустого места написано «нет данных» — на диаграмме столбцов такие места
   выглядели как пропуск.
   ============================================================ */

const METRICS = [
  { key: 'attendanceRate', label: 'Посещаемость', color: '#0D7A7C' },
  { key: 'quality', label: 'Качество знаний', color: '#FF8A65' },
  { key: 'success', label: 'Успеваемость', color: '#FFB020' },
] as const

type MetricKey = (typeof METRICS)[number]['key']

/** Среднее по тем показателям, что есть; null — у места нет ни одного. */
function meanOf(item: CompareItem): number | null {
  const values = METRICS.map((m) => item[m.key]).filter((v): v is number => v != null)
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
}

/** Места с данными — сверху, лучшие первыми; места совсем без данных — в конце, по названию. */
export function sortCompareItems(items: CompareItem[]): CompareItem[] {
  return [...items].sort((a, b) => {
    const ma = meanOf(a)
    const mb = meanOf(b)
    if (ma == null && mb == null) return a.name.localeCompare(b.name, 'ru')
    if (ma == null) return 1
    if (mb == null) return -1
    return mb - ma
  })
}

const STYLE = `
.ministry-cmp { display: grid; gap: 10px; }
.ministry-cmp-row { display: grid; grid-template-columns: minmax(150px, 1fr) 3fr; gap: 10px 18px; align-items: center; padding: 12px 14px; border-radius: 14px; background: var(--sp-surface-alt, rgba(255,255,255,0.55)); border: 1px solid var(--sp-border-soft, rgba(16,40,42,0.08)); }
.ministry-cmp-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
.ministry-cmp-legend { display: flex; flex-wrap: wrap; gap: 6px 18px; margin-bottom: 12px; font-size: 12.5px; }
.ministry-cmp-legend span { display: inline-flex; align-items: center; gap: 6px; }
@media (max-width: 720px) {
  .ministry-cmp-row { grid-template-columns: 1fr; }
  .ministry-cmp-metrics { grid-template-columns: 1fr; gap: 8px; }
}
`

function Bar({ label, value, color }: { label: string; value: number | null; color: string }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, color: SP.muted, marginBottom: 4 }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        <b style={{ color: value == null ? SP.muted : SP.text, fontWeight: value == null ? 400 : 700, fontStyle: value == null ? 'italic' : 'normal' }}>
          {value == null ? uiText('нет данных') : pct(value)}
        </b>
      </div>
      <div style={{ height: 8, borderRadius: 8, background: 'var(--sp-border-soft, rgba(16,40,42,0.08))', overflow: 'hidden' }}>
        {value != null && <div style={{ width: `${Math.min(100, Math.max(0, value))}%`, height: '100%', borderRadius: 8, background: color }} />}
      </div>
    </div>
  )
}

/** Сравнение мест списком с полосками; данных нет ни у одного места — пустая заглушка. */
export default function CompareList({ items }: { items: CompareItem[] }) {
  if (!items.some((it) => meanOf(it) != null)) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={uiText('Нет данных для сравнения.')} style={{ margin: '40px 0' }} />
  }
  const sorted = sortCompareItems(items)
  const shown = sorted.slice(0, COMPARE_LIMIT)
  return (
    <div>
      <style>{STYLE}</style>
      <div className="ministry-cmp-legend" style={{ color: SP.textMid }}>
        {METRICS.map((m) => (
          <span key={m.key}>
            <i style={{ width: 10, height: 10, borderRadius: 3, background: m.color, display: 'inline-block' }} />
            {uiText(m.label)}
          </span>
        ))}
      </div>
      <div className="ministry-cmp">
        {shown.map((it) => (
          <div key={it.id} className="ministry-cmp-row">
            <div style={{ fontWeight: 700, color: SP.text, minWidth: 0, overflowWrap: 'anywhere' }}>{it.name}</div>
            <div className="ministry-cmp-metrics">
              {METRICS.map((m) => (
                <Bar key={m.key} label={uiText(m.label)} value={it[m.key as MetricKey]} color={m.color} />
              ))}
            </div>
          </div>
        ))}
      </div>
      {sorted.length > shown.length && (
        <div style={{ marginTop: 10, fontSize: 12, color: SP.muted }}>{uiText('Показаны первые {0} из {1}', shown.length, sorted.length)}</div>
      )}
    </div>
  )
}
