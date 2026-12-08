import { uiText } from '../i18n/uiText'
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import dayjs from 'dayjs'

import { Text } from './Text'
import Card from './Card'
import { colors } from '../theme/colors'
import { themedStyles } from '../theme/themedStyles'
import { absenceMark } from '../lib/absenceMarks'
import type { AttendanceDay } from '../api/attendance'

/** Сколько дней показываем сразу; остальные — по кнопке. */
const SHORT = 5

/**
 * Пропуски для ученика и родителя: сколько и в какие дни. Дни «присутствовал» не показываются;
 * если пропусков нет, ничего не рисует.
 */
export default function AbsencesBlock({ items }: { items: AttendanceDay[] | null }) {
  const [all, setAll] = useState(false)
  const missed = (items ?? [])
    .filter((i) => i.status !== 'PRESENT')
    .sort((a, b) => b.date.localeCompare(a.date))
  if (missed.length === 0) return null

  // Дни и отдельные уроки считаем раздельно: пропущенный урок — не пропущенный день
  const days = missed.filter((i) => !i.subject)
  const lessons = missed.length - days.length
  const counts = (['ABSENT', 'SICK', 'VACATION'] as const)
    .map((status) => ({ status, count: days.filter((i) => i.status === status).length }))
    .filter((c) => c.count > 0)
  const summary = [
    ...counts.map((c) => `${absenceMark(c.status).label}: ${c.count}`),
    ...(lessons ? [`${uiText('Пропущено уроков')}: ${lessons}`] : []),
  ]

  return (
    <Card padding={14} style={styles.card}>
      <Text style={styles.title}>{uiText('Пропуски с начала учебного года')}</Text>
      <Text style={styles.summary}>{summary.join(' · ')}</Text>

      {(all ? missed : missed.slice(0, SHORT)).map((i) => {
        const mark = absenceMark(i.status)
        return (
          <View key={`${i.date}|${i.subject ?? ''}`} style={styles.row} accessible>
            <View style={[styles.mark, { backgroundColor: mark.color }]}>
              <Text style={styles.markText}>{mark.letter}</Text>
            </View>
            {/* Дата приходит как UTC-полночь: берём только календарную часть */}
            <Text style={styles.date}>{dayjs(i.date.slice(0, 10)).format('dd, D MMMM')}</Text>
            <Text style={styles.kind}>{i.subject ? uiText('Урок: {0}', i.subject) : mark.label}</Text>
          </View>
        )
      })}

      {missed.length > SHORT && (
        <Pressable onPress={() => setAll((v) => !v)} accessibilityRole="button" hitSlop={8}>
          <Text style={styles.more}>{all ? uiText('Свернуть') : uiText('Показать все: {0}', missed.length)}</Text>
        </Pressable>
      )}
    </Card>
  )
}

const styles = themedStyles(() => ({
  card: { gap: 10 },
  title: { fontSize: 16, fontWeight: '800', letterSpacing: -0.2, color: colors.text },
  summary: { fontSize: 13, color: colors.textMid },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mark: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  markText: { fontSize: 14, fontWeight: '800', color: '#FFFFFF' },
  date: { flex: 1, fontSize: 14, fontWeight: '700', color: colors.text },
  kind: { fontSize: 12, color: colors.muted },
  more: { fontSize: 13, fontWeight: '700', color: colors.primaryDeep, textAlign: 'center', paddingVertical: 2 },
}))
