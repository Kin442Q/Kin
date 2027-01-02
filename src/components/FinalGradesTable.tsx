import { useEffect, useRef, useState } from 'react'
import { Alert, App as AntdApp, Button, Input, Space, Spin, Typography } from 'antd'
import dayjs from 'dayjs'

import { uiText } from '../i18n/uiText'
import { SP } from './sprout'
import { termGradesApi, type YearGrades } from '../api/termGradesApi'

const { Text } = Typography

interface Props {
  groupId: string
  subjectId: string
  students: { id: string; firstName: string; lastName: string }[]
  /** Ставит только учитель; директор смотрит. */
  canGrade: boolean
  /** Есть несохранённые оценки: класс и предмет менять нельзя, иначе они пропадут. */
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => void
}

/** Среднее итогов четвертей, «половина — вверх», — то же правило, что на сервере (calculatePeriodGrade). */
export function periodValue(quarters: (number | null)[]): number | null {
  const parts = quarters.filter((v): v is number => v !== null)
  if (parts.length === 0 || parts.length !== quarters.length) return null
  const sum = parts.reduce((a, b) => a + b, 0)
  return Math.floor((2 * sum + parts.length) / (2 * parts.length))
}

const keyOf = (studentId: string, quarter: number) => `${studentId}|${quarter}`

/**
 * Итоговые оценки класса по предмету за учебный год: четыре четверти, полугодовые и годовая.
 * Учитель вписывает только итог четверти — обычные оценки за неё не нужны; остальное считает система.
 */
export default function FinalGradesTable({ groupId, subjectId, students, canGrade, onDirtyChange, onSaved }: Props) {
  const { message } = AntdApp.useApp()
  const [data, setData] = useState<YearGrades | null>(null)
  const [failed, setFailed] = useState(false)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const request = useRef(0)
  const box = useRef<HTMLDivElement>(null)

  const load = () => {
    const current = ++request.current
    setData(null)
    setFailed(false)
    setDraft({})
    termGradesApi
      .year({ groupId, subjectId })
      .then((r) => current === request.current && setData(r))
      .catch((e) => {
        if (current !== request.current) return
        setFailed(true)
        message.error(e?.response?.data?.message || uiText('Не удалось загрузить итоговые оценки'))
      })
  }
  useEffect(() => {
    load()
    return () => {
      request.current++
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, subjectId])

  const changes = Object.keys(draft).length
  useEffect(() => {
    onDirtyChange(changes > 0)
    if (!changes) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changes > 0])
  useEffect(() => () => onDirtyChange(false), []) // eslint-disable-line react-hooks/exhaustive-deps

  if (failed) {
    return (
      <Space direction="vertical">
        <Text type="secondary">{uiText('Не удалось загрузить итоговые оценки')}</Text>
        <Button onClick={load}>{uiText('Повторить')}</Button>
      </Space>
    )
  }
  if (!data) return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>

  const byStudent = new Map(data.items.map((i) => [i.studentId, i]))
  const valid = (s: string) => s === '' || (/^\d{1,2}$/.test(s) && Number(s) >= 1 && Number(s) <= data.scaleMax)
  const hasInvalid = Object.values(draft).some((s) => !valid(s))
  const outOfScale = data.items.some((i) => i.quarters.some((q) => q?.calculated.reason === 'OUT_OF_SCALE'))

  const edit = (studentId: string, quarter: number, text: string) => {
    const value = text.trim()
    const saved = byStudent.get(studentId)?.quarters[quarter - 1]?.manual?.value
    setDraft((prev) => {
      const next = { ...prev }
      if (value === (saved === undefined ? '' : String(saved))) delete next[keyOf(studentId, quarter)]
      else next[keyOf(studentId, quarter)] = value
      return next
    })
  }

  const save = async () => {
    setSaving(true)
    try {
      const marks = Object.entries(draft).map(([key, value]) => {
        const at = key.lastIndexOf('|')
        return { studentId: key.slice(0, at), quarter: Number(key.slice(at + 1)), value: value === '' ? null : Number(value) }
      })
      const fresh = await termGradesApi.setYear({ groupId, subjectId, marks })
      request.current++
      setData(fresh)
      setDraft({})
      message.success(uiText('Итоговые оценки сохранены'))
      onSaved()
    } catch (e: any) {
      message.error(e?.response?.data?.message || uiText('Ошибка сохранения'))
    } finally {
      setSaving(false)
    }
  }

  /** Enter — к следующему ученику в той же четверти, как в тетради. */
  const focusRow = (row: number, quarter: number) =>
    box.current?.querySelector<HTMLInputElement>(`input[data-cell="${row}-${quarter}"]`)?.focus()

  const th = { padding: '8px 6px', fontSize: 12, fontWeight: 700, color: SP.text, textAlign: 'center' as const, borderBottom: `1px solid ${SP.borderSoft}` }
  const td = { padding: '6px', textAlign: 'center' as const, borderBottom: `1px solid ${SP.borderSoft}` }
  const name = { position: 'sticky' as const, left: 0, zIndex: 1, background: SP.surface, textAlign: 'left' as const, minWidth: 150 }
  const total = { background: SP.surfaceAlt }

  const renderTotal = (label: string, student: string, values: (number | null)[]) => {
    const value = periodValue(values)
    return (
      <td style={{ ...td, ...total }} title={value === null ? uiText('Нужны итоги всех четвертей') : uiText('По четвертям: {0}', values.join(', '))}>
        <b aria-label={`${label}: ${student}`} style={{ fontSize: 16, color: value === null ? SP.muted : SP.text }}>
          {value ?? '—'}
        </b>
      </td>
    )
  }

  const quarterHead = (i: number) => {
    const q = data.quarters[i]
    return (
      <th key={i} scope="col" style={{ ...th, minWidth: 92 }}>
        {uiText('{0} четверть', q.number)}
        <div style={{ fontSize: 11, fontWeight: 400, color: SP.muted }}>
          {!q.started
            ? uiText('ещё не началась')
            : q.term
              ? `${dayjs(q.term.startDate.slice(0, 10)).format('DD.MM')}–${dayjs(q.term.endDate.slice(0, 10)).format('DD.MM')}`
              : uiText('обычные даты')}
        </div>
      </th>
    )
  }

  return (
    <div ref={box}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
        <div>
          <b style={{ color: SP.text }}>{uiText('Учебный год {0}', `${data.schoolYear}/${data.schoolYear + 1}`)}</b>
          <div style={{ fontSize: 12, color: SP.muted, maxWidth: 620 }}>
            {canGrade
              ? uiText('Впишите итог четверти (1–{0}). Обычные оценки за неё не нужны. Полугодовую и годовую система посчитает сама. Серая цифра — расчёт по оценкам журнала.', data.scaleMax)
              : uiText('Итоги четвертей ставит учитель. Полугодовую и годовую считает система.')}
          </div>
        </div>
        {canGrade && (
          <Space>
            <Button disabled={!changes || saving} onClick={() => setDraft({})}>{uiText('Отменить')}</Button>
            <Button type="primary" loading={saving} disabled={!changes || hasInvalid} onClick={save}>
              {changes ? uiText('Сохранить ({0})', changes) : uiText('Сохранить')}
            </Button>
          </Space>
        )}
      </div>
      {outOfScale && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 10 }}
          message={uiText(
            'Посчитать нельзя: есть оценки выше шкалы школы (1–{0}). Возможно, у школы неверно указана шкала оценок — сообщите администратору.',
            data.scaleMax,
          )}
        />
      )}
      {hasInvalid && (
        <Alert type="error" showIcon style={{ marginBottom: 10 }} message={uiText('Оценка должна быть целым числом от 1 до {0}', data.scaleMax)} />
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th scope="col" style={{ ...th, ...name }}>{uiText('Ученик')}</th>
              {quarterHead(0)}
              {quarterHead(1)}
              <th scope="col" style={{ ...th, ...total, minWidth: 92 }}>{uiText('1 полугодие')}</th>
              {quarterHead(2)}
              {quarterHead(3)}
              <th scope="col" style={{ ...th, ...total, minWidth: 92 }}>{uiText('2 полугодие')}</th>
              <th scope="col" style={{ ...th, ...total, minWidth: 92 }}>{uiText('Годовая')}</th>
            </tr>
          </thead>
          <tbody>
            {students.map((s, row) => {
              const fullName = `${s.lastName} ${s.firstName}`
              const item = byStudent.get(s.id)
              const effective = data.quarters.map((_, i) => {
                const mark = item?.quarters[i]
                const text = draft[keyOf(s.id, i + 1)]
                if (text === undefined) return mark?.value ?? null
                if (text === '') return mark?.calculated.value ?? null
                return valid(text) ? Number(text) : null
              })
              const cell = (i: number) => {
                const mark = item?.quarters[i]
                const text = draft[keyOf(s.id, i + 1)]
                const calculated = mark?.calculated.value ?? null
                if (!canGrade || !data.quarters[i].started || !item) {
                  return (
                    <td key={i} style={td}>
                      <span style={{ fontWeight: mark?.manual ? 700 : 400, color: mark?.manual ? SP.text : SP.muted }}>
                        {mark?.value ?? '—'}
                      </span>
                    </td>
                  )
                }
                return (
                  <td key={i} style={td}>
                    <Input
                      aria-label={uiText('{0} четверть: {1}', i + 1, fullName)}
                      data-cell={`${row}-${i + 1}`}
                      inputMode="numeric"
                      maxLength={2}
                      disabled={saving}
                      value={text ?? (mark?.manual ? String(mark.manual.value) : '')}
                      placeholder={calculated === null ? '' : String(calculated)}
                      status={text !== undefined && !valid(text) ? 'error' : undefined}
                      onChange={(e) => edit(s.id, i + 1, e.target.value)}
                      onPressEnter={() => focusRow(row + 1, i + 1)}
                      style={{ width: 56, textAlign: 'center', fontWeight: 700 }}
                    />
                  </td>
                )
              }
              return (
                <tr key={s.id}>
                  <th scope="row" style={{ ...td, ...name, fontWeight: 600, color: SP.text }}>{fullName}</th>
                  {cell(0)}
                  {cell(1)}
                  {renderTotal(uiText('1 полугодие'), fullName, effective.slice(0, 2))}
                  {cell(2)}
                  {cell(3)}
                  {renderTotal(uiText('2 полугодие'), fullName, effective.slice(2, 4))}
                  {renderTotal(uiText('Годовая'), fullName, effective)}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {changes > 0 && (
        <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
          {uiText('Есть несохранённые оценки. Нажмите «Сохранить».')}
        </Text>
      )}
    </div>
  )
}
