import { useState } from 'react'
import { Button, Card } from 'antd'
import dayjs from 'dayjs'
import { ChevronLeft, ChevronRight } from 'lucide-react'

import { uiText } from '../i18n/uiText'
import { SP } from './sprout'
import { gradeMonths, monthSummary, type SubjectMonth } from '../lib/monthSummary'
import type { ParentGrade } from '../api/parentApi'

function Row({ title, items }: { title: string; items: SubjectMonth[] }) {
  return (
    <div style={{ padding: '10px 12px', borderRadius: 12, border: `1px solid ${SP.borderSoft}`, background: SP.surface }}>
      <div style={{ fontSize: 12, color: SP.muted }}>{title}</div>
      {items.map((s) => (
        <div key={s.subjectId} style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginTop: 4 }}>
          <span style={{ minWidth: 0, overflowWrap: 'anywhere', color: SP.text }}>
            <b>{s.name}</b> <span style={{ fontSize: 12, color: SP.muted }}>{uiText('оценок: {0}', s.count)}</span>
          </span>
          <b style={{ fontSize: 18, color: SP.text }}>{s.average.toFixed(1)}</b>
        </div>
      ))}
    </div>
  )
}

/** Итоги месяца для родителя: предметы с самым высоким и самым низким средним баллом. Оценок нет — не рисуется. */
export default function MonthSummaryCard({ grades }: { grades: ParentGrade[] }) {
  const months = gradeMonths(grades)
  const [picked, setPicked] = useState<string | null>(null)
  if (months.length === 0) return null
  // По умолчанию последний месяц с оценками: первого числа новый месяц ещё пустой
  const index = picked && months.includes(picked) ? months.indexOf(picked) : months.length - 1
  const month = months[index]
  const { count, highest, lowest } = monthSummary(grades, month)

  return (
    <Card className="glass" bordered={false} title={uiText('Итоги месяца')} style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <Button
          type="text"
          icon={<ChevronLeft size={18} />}
          aria-label={uiText('Предыдущий месяц')}
          disabled={index === 0}
          onClick={() => setPicked(months[index - 1])}
        />
        <div style={{ flex: 1, textAlign: 'center', color: SP.text }}>
          <b>{dayjs(`${month}-01`).format('MMMM YYYY')}</b>
          <div style={{ fontSize: 12, color: SP.muted }}>{uiText('оценок: {0}', count)}</div>
        </div>
        <Button
          type="text"
          icon={<ChevronRight size={18} />}
          aria-label={uiText('Следующий месяц')}
          disabled={index === months.length - 1}
          onClick={() => setPicked(months[index + 1])}
        />
      </div>
      {highest.length === 0 ? (
        <div style={{ color: SP.textMid }}>{uiText('Оценок пока мало, чтобы подвести итог: нужно хотя бы 3 по одному предмету.')}</div>
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          <Row title={lowest.length ? uiText('Самый высокий балл') : uiText('Средний балл')} items={highest} />
          {lowest.length > 0 && <Row title={uiText('Самый низкий балл')} items={lowest} />}
        </div>
      )}
    </Card>
  )
}
