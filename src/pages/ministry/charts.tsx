import { Column, Line } from '@ant-design/charts'
import { Empty } from 'antd'
import dayjs from 'dayjs'

import { uiText } from '../../i18n/uiText'
import { useChartTheme } from '../../theme/chartTheme'
import type { SchoolRow, TrendPoint } from '../../api/ministryApi'
import { SP } from '../../components/sprout'
import { pct } from './shared'

/* ============================================================
   Диаграммы сводки министерства. Данные для них готовят чистые функции
   (trendData, schoolScores, compareData): их проверяют тестами без отрисовки.
   ============================================================ */

export interface TrendDatum {
  week: string
  metric: string
  value: number
}

/** Недели → точки линий: средний балл, качество знаний и посещаемость. Пустое значение — точки нет (не ноль). */
export function trendData(weeks: TrendPoint[]): TrendDatum[] {
  const out: TrendDatum[] = []
  for (const w of weeks) {
    const label = dayjs(w.weekStart).format('DD.MM')
    if (w.avgPercent != null) out.push({ week: label, metric: uiText('Средний балл'), value: w.avgPercent })
    if (w.quality != null) out.push({ week: label, metric: uiText('Качество знаний'), value: w.quality })
    if (w.attendanceRate != null) out.push({ week: label, metric: uiText('Посещаемость'), value: w.attendanceRate })
  }
  return out
}

export type ScoreSchool = Pick<SchoolRow, 'id' | 'name' | 'avgPercent'> & { flags: Pick<SchoolRow['flags'], 'scaleMismatch'> }

export interface ScoreDatum {
  id: string
  name: string
  value: number
}

/** Сколько школ показываем с каждого края: самых высоких и самых низких. */
export const SCORE_LIMIT = 5

/**
 * Школы с самым высоким и самым низким средним баллом (в процентах от шкалы). Одна школа не бывает
 * в обоих списках сразу. Школы с неверной шкалой и без оценок идут отдельно: сравнивать их не с чем.
 */
export function schoolScores(schools: ScoreSchool[]) {
  const rated: ScoreDatum[] = []
  const scale: string[] = []
  let none = 0
  for (const s of schools) {
    if (s.flags.scaleMismatch) scale.push(s.name)
    else if (s.avgPercent == null) none++
    else rated.push({ id: s.id, name: s.name, value: s.avgPercent })
  }
  rated.sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
  const high = rated.slice(0, Math.min(SCORE_LIMIT, Math.ceil(rated.length / 2)))
  const low = rated.slice(high.length).slice(-SCORE_LIMIT).reverse()
  return { high, low, between: rated.length - high.length - low.length, scale, none }
}

export interface CompareItem {
  id: string
  name: string
  quality: number | null
  success: number | null
  attendanceRate: number | null
}

export interface CompareDatum {
  place: string
  metric: string
  value: number
}

/** Сколько мест показываем на одной диаграмме: больше — подписи сливаются. */
export const COMPARE_LIMIT = 20

/** Места → столбцы по трём показателям; нет данных — столбца нет. */
export function compareData(items: CompareItem[]): CompareDatum[] {
  const out: CompareDatum[] = []
  for (const it of items.slice(0, COMPARE_LIMIT)) {
    if (it.quality != null) out.push({ place: it.name, metric: uiText('Качество знаний'), value: it.quality })
    if (it.success != null) out.push({ place: it.name, metric: uiText('Успеваемость'), value: it.success })
    if (it.attendanceRate != null) out.push({ place: it.name, metric: uiText('Посещаемость'), value: it.attendanceRate })
  }
  return out
}

const empty = (text: string) => <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text} style={{ margin: '40px 0' }} />

/** Динамика по неделям: три линии в процентах. */
export function TrendChart({ weeks }: { weeks: TrendPoint[] }) {
  const theme = useChartTheme()
  const data = trendData(weeks)
  if (!data.length) return empty(uiText('За период нет оценок и отметок посещаемости.'))
  return (
    <Line
      theme={theme}
      data={data}
      xField="week"
      yField="value"
      colorField="metric"
      height={300}
      scale={{ y: { domainMin: 0, domainMax: 100 } }}
      axis={{ y: { title: '%' }, x: { title: uiText('Неделя с') } }}
      point={{ shapeField: 'circle', sizeField: 3 }}
      legend={{ color: { position: 'top' } }}
    />
  )
}

function ScoreList({ title, color, items }: { title: string; color: string; items: ScoreDatum[] }) {
  return (
    <section>
      <div style={{ fontWeight: 600, color: SP.text, marginBottom: 8 }}>{title}</div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
        {items.map((s) => (
          <li key={s.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, color: SP.text }}>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{s.name}</span>
              <span style={{ fontWeight: 600, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{pct(s.value)}</span>
            </div>
            <div aria-hidden style={{ height: 8, borderRadius: 4, background: SP.borderSoft, marginTop: 4, overflow: 'hidden' }}>
              <div style={{ width: `${Math.min(100, Math.max(0, s.value))}%`, height: '100%', borderRadius: 4, background: color }} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Школы с самым высоким и самым низким средним баллом: полоски от 0 до 100 %. */
export function ScoresChart({ schools }: { schools: ScoreSchool[] }) {
  if (!schools.length) return empty(uiText('Школ нет.'))
  const { high, low, between, scale, none } = schoolScores(schools)
  const note = { fontSize: 13, color: SP.textMid } as const
  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {high.length === 0 && <div style={note}>{uiText('Пока нет школ, у которых можно посчитать средний балл.')}</div>}
      {high.length > 0 && (
        <ScoreList title={low.length ? uiText('Самый высокий балл') : uiText('Средний балл')} color={SP.primary} items={high} />
      )}
      {between > 0 && <div style={note}>{uiText('Между ними ещё школ: {0}', between)}</div>}
      {low.length > 0 && <ScoreList title={uiText('Самый низкий балл')} color={SP.rose} items={low} />}
      {scale.length > 0 && (
        <div style={{ ...note, background: SP.yellowSoft, borderRadius: 10, padding: '10px 12px', overflowWrap: 'anywhere' }}>
          <div style={{ fontWeight: 600, color: SP.text }}>{uiText('Балл не посчитан, проверьте шкалу: {0}', scale.length)}</div>
          {scale.slice(0, SCORE_LIMIT).join(', ')}
          {scale.length > SCORE_LIMIT && '…'}
        </div>
      )}
      {none > 0 && <div style={note}>{uiText('Школ без оценок за период: {0}', none)}</div>}
    </div>
  )
}

/** Сравнение областей, районов или школ: сгруппированные столбцы. */
export function CompareChart({ items }: { items: CompareItem[] }) {
  const theme = useChartTheme()
  const data = compareData(items)
  if (!data.length) return empty(uiText('Нет данных для сравнения.'))
  return (
    <Column
      theme={theme}
      data={data}
      xField="place"
      yField="value"
      colorField="metric"
      group
      height={320}
      scale={{ y: { domainMin: 0, domainMax: 100 } }}
      axis={{ y: { title: '%' }, x: { labelAutoRotate: true } }}
      legend={{ color: { position: 'top' } }}
    />
  )
}
