import { useState } from 'react'
import { Pressable, View } from 'react-native'
import dayjs from 'dayjs'
import { ChevronLeft } from 'lucide-react-native'

import { uiText } from '../i18n/uiText'
import { Text } from './Text'
import { addMonths, monthCells } from '../lib/lessonDays'
import { colors, radius } from '../theme/colors'
import { themedStyles } from '../theme/themedStyles'

interface Props {
  /** Выбранный день «YYYY-MM-DD» */
  value: string
  today: string
  /** Серый день, который нажать нельзя */
  isDisabled: (day: string) => boolean
  onSelect: (day: string) => void
}

/** Календарь на месяц (с понедельника). Дни без урока серые и не нажимаются; листать в будущее нельзя. */
export default function LessonCalendar({ value, today, isDisabled, onSelect }: Props) {
  const [month, setMonth] = useState(value.slice(0, 7))
  const lastMonth = month >= today.slice(0, 7)

  return (
    <View style={styles.box}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={uiText("Предыдущий месяц")}
          onPress={() => setMonth(addMonths(month, -1))}
          hitSlop={10}
          style={styles.arrow}
        >
          <ChevronLeft size={18} color={colors.text} />
        </Pressable>
        <Text style={styles.month}>{dayjs(`${month}-01`).format('MMMM YYYY')}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={uiText("Следующий месяц")}
          disabled={lastMonth}
          onPress={() => setMonth(addMonths(month, 1))}
          hitSlop={10}
          style={[styles.arrow, lastMonth && { opacity: 0.3 }]}
        >
          <ChevronLeft size={18} color={colors.text} style={{ transform: [{ rotate: '180deg' }] }} />
        </Pressable>
      </View>

      <View style={styles.grid}>
        {/* 2024-01-01 — понедельник */}
        {[1, 2, 3, 4, 5, 6, 7].map((n) => (
          <View key={`w${n}`} style={styles.cell}>
            <Text style={styles.weekday}>{dayjs(`2024-01-0${n}`).format('dd')}</Text>
          </View>
        ))}
        {monthCells(month).map((day, i) => {
          if (!day) return <View key={`e${i}`} style={styles.cell} />
          const disabled = isDisabled(day)
          const selected = day === value && !disabled
          return (
            <View key={day} style={styles.cell}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={dayjs(day).format('D MMMM')}
                accessibilityState={{ disabled, selected }}
                disabled={disabled}
                onPress={() => onSelect(day)}
                style={[styles.day, !disabled && styles.dayOpen, day === today && styles.dayToday, selected && styles.daySelected]}
              >
                <Text style={[styles.dayText, disabled && styles.dayTextOff, selected && styles.dayTextSelected]}>
                  {Number(day.slice(8))}
                </Text>
              </Pressable>
            </View>
          )
        })}
      </View>
    </View>
  )
}

const styles = themedStyles(() => ({
  box: { backgroundColor: colors.surfaceAlt, borderRadius: radius.md, padding: 8, gap: 6 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  arrow: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  month: { fontSize: 15, fontWeight: '800', color: colors.text, textTransform: 'capitalize' },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: '14.28%', height: 40, alignItems: 'center', justifyContent: 'center' },
  weekday: { fontSize: 12, fontWeight: '700', color: colors.muted },
  day: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  dayOpen: { backgroundColor: colors.surfaceSolid },
  dayToday: { borderWidth: 1.5, borderColor: colors.primary },
  daySelected: { backgroundColor: colors.primary },
  dayText: { fontSize: 14, fontWeight: '800', color: colors.text },
  dayTextOff: { fontWeight: '400', color: colors.muted, opacity: 0.45 },
  dayTextSelected: { color: colors.onPrimary },
}))
