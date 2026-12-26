import { useState } from 'react'
import { Pressable, View } from 'react-native'
import dayjs from 'dayjs'
import { ChevronLeft, ChevronRight } from 'lucide-react-native'

import { uiText } from '../i18n/uiText'
import { Text } from './Text'
import Card from './Card'
import { colors } from '../theme/colors'
import { themedStyles } from '../theme/themedStyles'
import { gradeMonths, monthSummary, type SubjectMonth } from '../lib/monthSummary'
import type { ParentGradeDto } from '../api/parent'

function Rows({ title, items }: { title: string; items: SubjectMonth[] }) {
  return (
    <View style={styles.group}>
      <Text style={styles.label}>{title}</Text>
      {items.map((s) => (
        <View key={s.subjectId} style={styles.row} accessible>
          <View style={{ flex: 1 }}>
            <Text style={styles.name}>{s.name}</Text>
            <Text style={styles.label}>{uiText('оценок: {0}', s.count)}</Text>
          </View>
          <Text style={styles.value}>{s.average.toFixed(1)}</Text>
        </View>
      ))}
    </View>
  )
}

/** Итоги месяца для родителя: предметы с самым высоким и самым низким средним баллом. Оценок нет — не рисуется. */
export default function MonthSummaryBlock({ grades }: { grades: ParentGradeDto[] }) {
  const [picked, setPicked] = useState<string | null>(null)
  const months = gradeMonths(grades)
  if (months.length === 0) return null
  // По умолчанию последний месяц с оценками: первого числа новый месяц ещё пустой
  const index = picked && months.includes(picked) ? months.indexOf(picked) : months.length - 1
  const month = months[index]
  const { count, highest, lowest } = monthSummary(grades, month)
  const first = index === 0
  const last = index === months.length - 1

  return (
    <Card padding={14} style={styles.card}>
      <Text style={styles.title}>{uiText('Итоги месяца')}</Text>
      <View style={styles.head}>
        <Pressable
          onPress={() => setPicked(months[index - 1])}
          disabled={first}
          accessibilityRole="button"
          accessibilityLabel={uiText('Предыдущий месяц')}
          accessibilityState={{ disabled: first }}
          style={[styles.arrow, first && styles.off]}
        >
          <ChevronLeft size={20} color={colors.text} />
        </Pressable>
        <View style={{ flex: 1, alignItems: 'center' }}>
          <Text style={styles.name}>{dayjs(`${month}-01`).format('MMMM YYYY')}</Text>
          <Text style={styles.label}>{uiText('оценок: {0}', count)}</Text>
        </View>
        <Pressable
          onPress={() => setPicked(months[index + 1])}
          disabled={last}
          accessibilityRole="button"
          accessibilityLabel={uiText('Следующий месяц')}
          accessibilityState={{ disabled: last }}
          style={[styles.arrow, last && styles.off]}
        >
          <ChevronRight size={20} color={colors.text} />
        </Pressable>
      </View>
      {highest.length === 0 ? (
        <Text style={styles.note}>{uiText('Оценок пока мало, чтобы подвести итог: нужно хотя бы 3 по одному предмету.')}</Text>
      ) : (
        <>
          <Rows title={lowest.length ? uiText('Самый высокий балл') : uiText('Средний балл')} items={highest} />
          {lowest.length > 0 && <Rows title={uiText('Самый низкий балл')} items={lowest} />}
        </>
      )}
    </Card>
  )
}

const styles = themedStyles(() => ({
  card: { gap: 10 },
  title: { fontSize: 16, fontWeight: '800', letterSpacing: -0.2, color: colors.text },
  head: { flexDirection: 'row', alignItems: 'center' },
  arrow: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.3 },
  group: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  name: { fontSize: 15, fontWeight: '700', color: colors.text },
  label: { fontSize: 12, color: colors.muted },
  value: { fontSize: 20, fontWeight: '800', color: colors.text },
  note: { fontSize: 13, color: colors.textMid, lineHeight: 18 },
}))
