import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'

import { uiText } from '../i18n/uiText'
import { Text } from './Text'
import BottomModal from './BottomModal'
import Btn from './Btn'
import Card from './Card'
import { colors, radius } from '../theme/colors'
import { themedStyles } from '../theme/themedStyles'
import { gradeTone } from '../lib/gradeStyle'
import { notify, notifyError } from '../lib/notify'
import { termGradesApi, type TermGradeItem, type YearGrades } from '../api/termGrades'

interface Props {
  groupId: string
  subjectId: string
  subjectName: string
  students: { id: string; firstName: string; lastName: string }[]
  /** Меняется при «потянуть, чтобы обновить». */
  version: number
  /** Итог четверти изменился: журнал тоже показывает его. */
  onSaved: () => void
}

/**
 * Итоговые оценки класса за учебный год — то же, что таблица на сайте (FinalGradesTable).
 * Учитель нажимает на четверть и ставит итог; полугодовые и годовую считает сервер.
 */
export default function FinalGradesList({ groupId, subjectId, subjectName, students, version, onSaved }: Props) {
  const [data, setData] = useState<YearGrades | null>(null)
  const [failed, setFailed] = useState(false)
  const [target, setTarget] = useState<{ studentId: string; quarter: number } | null>(null)
  const [value, setValue] = useState<number | null>(null)
  const [busy, setBusy] = useState<'next' | 'save' | 'reset' | null>(null)
  // Отвечает только последний запрос: оценки другого класса не должны подмениться
  const request = useRef(0)

  const load = async () => {
    const current = ++request.current
    setFailed(false)
    try {
      const r = await termGradesApi.year({ groupId, subjectId })
      if (current === request.current) setData(r)
    } catch (e) {
      if (current !== request.current) return
      setFailed(true)
      notifyError(e, { fallback: uiText('Не удалось загрузить итоговые оценки') })
    }
  }

  useEffect(() => {
    setData(null)
    setTarget(null)
  }, [groupId, subjectId])
  useEffect(() => {
    void load()
    return () => {
      request.current++
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, subjectId, version])

  if (!data) {
    return failed ? (
      <Btn variant="secondary" block onPress={() => void load()}>
        {uiText('Повторить')}
      </Btn>
    ) : (
      <View style={styles.loader}>
        <ActivityIndicator color={colors.primary} />
      </View>
    )
  }

  const byStudent = new Map(data.items.map((i) => [i.studentId, i]))
  const markOf = (studentId: string, quarter: number): TermGradeItem | null =>
    byStudent.get(studentId)?.quarters[quarter - 1] ?? null

  const open = (studentId: string, quarter: number) => {
    setTarget({ studentId, quarter })
    setValue(markOf(studentId, quarter)?.manual?.value ?? null)
  }

  const index = target ? students.findIndex((s) => s.id === target.studentId) : -1
  const student = index >= 0 ? students[index] : null
  const next = index >= 0 ? students[index + 1] : undefined
  const mark = target ? markOf(target.studentId, target.quarter) : null
  const manual = mark?.manual?.value ?? null

  const run = async (action: 'next' | 'save' | 'reset') => {
    if (!target) return
    setBusy(action)
    const current = ++request.current
    try {
      const fresh = await termGradesApi.setYear({
        groupId,
        subjectId,
        marks: [{ ...target, value: action === 'reset' ? null : value }],
      })
      if (current !== request.current) return
      setData(fresh)
      onSaved()
      if (action === 'next' && next) {
        setTarget({ studentId: next.id, quarter: target.quarter })
        const saved = fresh.items.find((i) => i.studentId === next.id)?.quarters[target.quarter - 1]
        setValue(saved?.manual?.value ?? null)
      } else {
        setTarget(null)
        notify.success(action === 'reset' ? uiText('Оценка учителя сброшена') : uiText('Итоговые оценки сохранены'))
      }
    } catch (e) {
      notifyError(e)
    } finally {
      setBusy(null)
    }
  }

  const cell = (label: string, shown: number | null, byTeacher: boolean, total: boolean) => {
    const tone = gradeTone(shown, data.scaleMax)
    return (
      <>
        <Text style={styles.cellLabel} numberOfLines={1} adjustsFontSizeToFit>
          {label}
        </Text>
        <View
          style={[
            styles.mark,
            total ? styles.total : byTeacher ? { backgroundColor: tone.bg } : shown !== null ? styles.calculated : styles.empty,
          ]}
        >
          <Text style={[styles.markText, { color: byTeacher && !total ? tone.fg : colors.text }]}>{shown ?? '—'}</Text>
        </View>
      </>
    )
  }

  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.hint}>
        {uiText('Нажмите на четверть и поставьте итог — обычные оценки за неё не нужны. Полугодовую и годовую система посчитает сама. Пунктир — расчёт по оценкам журнала.')}
      </Text>

      {students.map((s) => {
        const name = `${s.lastName} ${s.firstName}`.trim()
        const item = byStudent.get(s.id)
        const quarter = (n: number) => {
          const m = markOf(s.id, n)
          const off = !item || !data.quarters[n - 1].started
          return (
            <Pressable
              key={n}
              disabled={off}
              onPress={() => open(s.id, n)}
              accessibilityRole="button"
              accessibilityState={{ disabled: off }}
              accessibilityLabel={`${uiText('{0} четверть: {1}', n, name)}, ${m?.value ?? '—'}`}
              style={[styles.cell, off && styles.off]}
            >
              {cell(uiText('{0} чет.', n), m?.value ?? null, m?.source === 'TEACHER', false)}
            </Pressable>
          )
        }
        const total = (key: string, label: string, full: string, shown: number | null) => (
          <View key={key} style={styles.cell} accessible accessibilityLabel={`${full}: ${name}, ${shown ?? '—'}`}>
            {cell(label, shown, false, true)}
          </View>
        )
        return (
          <Card key={s.id} padding={12}>
            <Text style={styles.name}>{name}</Text>
            <View style={styles.cells}>
              {quarter(1)}
              {quarter(2)}
              {total('h1', uiText('{0} пол.', 1), uiText('1 полугодие'), item?.half1?.value ?? null)}
              {quarter(3)}
              {quarter(4)}
              {total('h2', uiText('{0} пол.', 2), uiText('2 полугодие'), item?.half2?.value ?? null)}
              {total('y', uiText('Год'), uiText('Годовая'), item?.year?.value ?? null)}
            </View>
          </Card>
        )
      })}

      <BottomModal
        visible={!!target && !!student}
        onClose={() => setTarget(null)}
        title={student ? `${student.lastName} ${student.firstName}` : ''}
      >
        {target && (
          <>
            <Text style={styles.hint}>
              {subjectName} · {uiText('{0} четверть', target.quarter)}
              {mark && mark.calculated.value !== null ? ` · ${uiText('расчёт: {0}', mark.calculated.value)}` : ''}
            </Text>
            <View style={styles.keys} accessibilityRole="radiogroup" accessibilityLabel={uiText('Итоговая оценка')}>
              {Array.from({ length: data.scaleMax }, (_, i) => i + 1).map((v) => {
                const on = value === v
                return (
                  <Pressable
                    key={v}
                    onPress={() => setValue(v)}
                    disabled={!!busy}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={uiText('Оценка {0}', v)}
                    style={[styles.key, on && styles.keyOn]}
                  >
                    <Text style={[styles.keyText, on && styles.keyTextOn]}>{v}</Text>
                  </Pressable>
                )
              })}
            </View>
            {next && (
              <Btn block loading={busy === 'next'} disabled={value === null || !!busy} onPress={() => void run('next')}>
                {uiText('Сохранить и к следующему')}
              </Btn>
            )}
            <Btn
              block
              variant={next ? 'secondary' : 'primary'}
              loading={busy === 'save'}
              disabled={value === null || value === manual || !!busy}
              onPress={() => void run('save')}
            >
              {uiText('Сохранить')}
            </Btn>
            {manual !== null && (
              <Btn block variant="ghost" loading={busy === 'reset'} disabled={!!busy} onPress={() => void run('reset')}>
                {uiText('Сбросить')}
              </Btn>
            )}
          </>
        )}
      </BottomModal>
    </View>
  )
}

const styles = themedStyles(() => ({
  loader: { paddingVertical: 40, alignItems: 'center' },
  hint: { fontSize: 13, color: colors.textMid, lineHeight: 18 },
  name: { fontSize: 15, fontWeight: '700', color: colors.text },
  cells: { flexDirection: 'row', gap: 4, marginTop: 8 },
  cell: { flex: 1, alignItems: 'center', gap: 3 },
  off: { opacity: 0.4 },
  cellLabel: { fontSize: 11, color: colors.textMid },
  mark: { alignSelf: 'stretch', height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  calculated: { borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.primary },
  empty: { borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.field },
  total: { backgroundColor: colors.surfaceAlt },
  markText: { fontSize: 16, fontWeight: '800' },
  keys: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' },
  key: {
    width: 56,
    height: 56,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.field,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  keyOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  keyText: { fontSize: 22, fontWeight: '800', color: colors.text },
  keyTextOn: { color: colors.onPrimary },
}))
