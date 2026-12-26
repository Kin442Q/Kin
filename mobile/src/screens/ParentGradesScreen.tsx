import { uiLanguage, uiText } from '../i18n/uiText'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, View } from 'react-native'
import dayjs from 'dayjs'
import { ChevronDown } from 'lucide-react-native'

import { Text } from '../components/Text'
import Screen from '../components/Screen'
import Card from '../components/Card'
import EmptyState from '../components/EmptyState'
import { ScreenHeading } from '../components/ui'
import { colors, radius } from '../theme/colors'
import { averageColor, gradeTone } from '../lib/gradeStyle'
import { gradeScaleMax } from '../lib/gradeMarks'
import { essayCaption, formatGrade, isEssay } from '../lib/essayGrade'
import { trendLabel, weeklyTrend } from '../lib/gradeTrend'
import { hasFeature } from '../lib/features'
import { useAuthStore } from '../store/authStore'
import {
  parentApi,
  type GradeStatsRow,
  type KidDto,
  type ParentGradeDto,
  type ParentHomeworkDto,
} from '../api/parent'

import { themedStyles } from '../theme/themedStyles'
import { notifyError } from '../lib/notify'
import TermGradesBlock from '../components/TermGradesBlock'
import AbsencesBlock from '../components/AbsencesBlock'
import MonthSummaryBlock from '../components/MonthSummaryBlock'
import { schoolYearStart } from '../lib/schoolYear'
import type { AttendanceDay } from '../api/attendance'
import type { StudentTermReport } from '../api/termGrades'
/** Оценки и домашние задания ребёнка: средний балл, предметы с последними оценками. */
export default function ParentGradesScreen() {
  const user = useAuthStore((s) => s.user)
  const showHomework = hasFeature(user, 'homework')
  const showTerms = hasFeature(user, 'terms')
  const showAttendance = hasFeature(user, 'attendance')

  const [kids, setKids] = useState<KidDto[]>([])
  const [activeKidId, setActiveKidId] = useState<string | null>(null)
  const [grades, setGrades] = useState<ParentGradeDto[]>([])
  const [stats, setStats] = useState<GradeStatsRow[]>([])
  const [homework, setHomework] = useState<ParentHomeworkDto[]>([])
  // Итоги четвертей; вместе с id ребёнка, чтобы не показать итоги другого
  const [termReport, setTermReport] = useState<{ kidId: string; report: StudentTermReport } | null>(null)
  // Пропуски — тоже вместе с id ребёнка
  const [attendance, setAttendance] = useState<{ kidId: string; items: AttendanceDay[] } | null>(null)
  const [tab, setTab] = useState<'grades' | 'homework'>('grades')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const loadKids = useCallback(async () => {
    try {
      const list = await parentApi.myKids()
      setKids(list)
      if (list.length && !activeKidId) setActiveKidId(list[0].id)
      else if (!list.length) setLoading(false)
    } catch (e: any) {
      notifyError(e)
      setLoading(false)
    }
  }, [activeKidId])

  const loadData = useCallback(async () => {
    if (!activeKidId) return
    try {
      const [g, s, h, t, a, lessons] = await Promise.all([
        parentApi.grades(activeKidId),
        parentApi.gradeStats(activeKidId),
        showHomework ? parentApi.homework(activeKidId).catch(() => [] as ParentHomeworkDto[]) : Promise.resolve([] as ParentHomeworkDto[]),
        // Раздел периодов у школы может быть выключен — тогда просто без итогов
        showTerms ? parentApi.termGrades(activeKidId).catch(() => null) : Promise.resolve(null),
        showAttendance
          ? parentApi.attendance(activeKidId, schoolYearStart(), dayjs().format('YYYY-MM-DD')).catch(() => null)
          : Promise.resolve(null),
        showAttendance
          ? parentApi.lessonAbsences(activeKidId, schoolYearStart(), dayjs().format('YYYY-MM-DD')).catch(() => [])
          : Promise.resolve([]),
      ])
      setGrades(g)
      setStats(s)
      setHomework(h)
      setTermReport(t ? { kidId: activeKidId, report: t } : null)
      setAttendance(a ? { kidId: activeKidId, items: [...a, ...lessons] } : null)
    } catch (e: any) {
      notifyError(e)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [activeKidId, showHomework, showTerms, showAttendance])

  useEffect(() => {
    loadKids()
  }, [loadKids])
  useEffect(() => {
    if (activeKidId) loadData()
  }, [activeKidId, loadData])

  // Последние оценки по предметам (от старых к новым, не больше шести)
  const marksBySubject = useMemo(() => {
    const map = new Map<string, number[]>()
    const sorted = [...grades].sort((a, b) => a.date.localeCompare(b.date))
    for (const g of sorted) {
      const arr = map.get(g.subjectId) ?? []
      arr.push(g.value)
      map.set(g.subjectId, arr)
    }
    return map
  }, [grades, uiLanguage()])

  const kid = kids.find((k) => k.id === activeKidId) ?? kids[0]
  const rows = stats.filter((s) => s.count > 0)
  const overall = rows.length ? rows.reduce((a, r) => a + r.average, 0) / rows.length : null
  const scaleMax = gradeScaleMax(
    termReport?.kidId === activeKidId ? termReport.report.scaleMax : undefined,
    grades.map((g) => g.value),
  )
  // Оценки за изложения (сервер отдаёт новые первыми): родитель видит, из чего получился итог
  const essays = grades.filter(isEssay).slice(0, 10)
  // Как изменился средний балл за неделю; null, если сравнивать не с чем или он не изменился
  const trend = useMemo(() => weeklyTrend(grades), [grades, uiLanguage()])
  const upcoming = [...homework]
    .filter((h) => !dayjs(h.dueDate).isBefore(dayjs().startOf('day')))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))

  if (loading) {
    return (
      <Screen>
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      </Screen>
    )
  }
  if (!kid) {
    return (
      <Screen>
        <EmptyState title={uiText("Нет данных")} hint={uiText("К вашему аккаунту пока не привязан ни один ученик.")} />
      </Screen>
    )
  }

  const cycleKid = () => {
    if (kids.length < 2) return
    const i = kids.findIndex((k) => k.id === kid.id)
    setActiveKidId(kids[(i + 1) % kids.length].id)
  }

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true)
              loadData()
            }}
            tintColor={colors.primary}
          />
        }
      >
        <ScreenHeading
          eyebrow={`${kid.firstName}${kid.group?.name ? ' · ' + kid.group.name : ''}`}
          title={uiText("Оценки")}
          right={
            kids.length > 1 ? (
              <Pressable onPress={cycleKid} accessibilityRole="button" accessibilityLabel={uiText("Сменить ребёнка")} style={styles.switch}>
                <Text style={styles.switchText}>{kid.firstName}</Text>
                <ChevronDown size={15} color={colors.textMid} />
              </Pressable>
            ) : undefined
          }
        />

        {showHomework && (
          <View style={styles.seg} accessibilityRole="tablist">
            {(['grades', 'homework'] as const).map((m) => {
              const on = tab === m
              return (
                <Pressable
                  key={m}
                  onPress={() => setTab(m)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  style={[styles.segItem, on && styles.segOn]}
                >
                  <Text style={[styles.segText, on && { color: '#FFFFFF' }]}>{m === 'grades' ? uiText("Оценки") : uiText("Домашние задания")}</Text>
                </Pressable>
              )
            })}
          </View>
        )}

        {tab === 'grades' ? (
          <>
            <View style={styles.avgCard}>
              <View style={{ gap: 2 }}>
                <Text style={styles.avgLabel}>{uiText("Средний балл")}</Text>
                <Text style={styles.avgValue}>{overall != null ? overall.toFixed(1) : '—'}</Text>
              </View>
              <View style={styles.avgChip}>
                <Text style={styles.avgChipText}>
                  {trend != null
                    ? trendLabel(trend)
                    : `${grades.length} ${grades.length === 1 ? uiText("оценка") : grades.length < 5 && grades.length > 0 ? uiText("оценки") : uiText("оценок")}`}
                </Text>
              </View>
            </View>

            <MonthSummaryBlock key={`month-${kid.id}`} grades={grades} />
            <TermGradesBlock key={kid.id} report={termReport?.kidId === kid.id ? termReport.report : null} />
            <AbsencesBlock key={`absences-${kid.id}`} items={attendance?.kidId === kid.id ? attendance.items : null} />

            {rows.length === 0 ? (
              <EmptyState title={uiText("Оценок пока нет")} hint={uiText("Они появятся здесь, как только учитель поставит первую.")} />
            ) : (
              rows.map((r) => {
                const marks = (marksBySubject.get(r.subjectId) ?? []).slice(-6)
                return (
                  <Card key={r.subjectId} padding={12} style={styles.subjectRow}>
                    <View style={{ flex: 1, gap: 6 }}>
                      <Text style={styles.subjectName} numberOfLines={1}>
                        {r.name}
                      </Text>
                      <View style={styles.marks}>
                        {marks.map((v, i) => {
                          const tone = gradeTone(v, scaleMax)
                          return (
                            <View key={i} style={[styles.mark, { backgroundColor: tone.bg }]}>
                              <Text style={[styles.markText, { color: tone.fg }]}>{formatGrade(v)}</Text>
                            </View>
                          )
                        })}
                      </View>
                    </View>
                    <Text style={[styles.avg, { color: averageColor(r.average, scaleMax) }]}>{r.average.toFixed(1)}</Text>
                  </Card>
                )
              })
            )}

            {essays.length > 0 && <Text style={styles.sectionTitle}>{uiText("Изложения")}</Text>}
            {essays.map((g) => {
              const tone = gradeTone(g.value, scaleMax)
              return (
                <Card key={g.id} padding={12} style={styles.subjectRow}>
                  <View style={[styles.essayBadge, { backgroundColor: tone.bg }]}>
                    <Text style={[styles.essayBadgeText, { color: tone.fg }]}>{formatGrade(g.value)}</Text>
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.subjectName} numberOfLines={1}>
                      {g.subject?.name ?? '—'}
                    </Text>
                    <Text style={styles.essayMeta}>
                      {essayCaption(g)} · {dayjs(g.date).format('D MMM')}
                    </Text>
                    {g.comment ? <Text style={styles.hwDesc}>{g.comment}</Text> : null}
                  </View>
                </Card>
              )
            })}
          </>
        ) : upcoming.length === 0 ? (
          <EmptyState title={uiText("Заданий нет")} hint={uiText("Ближайших домашних заданий не найдено.")} />
        ) : (
          upcoming.map((h) => (
            <Card key={h.id} padding={14} style={{ gap: 4 }}>
              <View style={styles.hwHead}>
                <Text style={styles.subjectName} numberOfLines={1}>
                  {h.subject?.name ?? uiText("Задание")}
                </Text>
                <Text style={styles.due}>{uiText("до") + " "}{dayjs(h.dueDate).format('D MMM')}</Text>
              </View>
              <Text style={styles.hwText}>{h.title}</Text>
              {h.description ? <Text style={styles.hwDesc}>{h.description}</Text> : null}
            </Card>
          ))
        )}
      </ScrollView>
    </Screen>
  )
}

const styles = themedStyles(() => ({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  container: { padding: 16, gap: 12 },
  switch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
  },
  switchText: { fontSize: 13, fontWeight: '700', color: colors.text },
  seg: { flexDirection: 'row', gap: 6, padding: 4, borderRadius: 16, backgroundColor: colors.surface },
  segItem: { flex: 1, paddingVertical: 9, borderRadius: 12, alignItems: 'center' },
  segOn: { backgroundColor: colors.primary },
  segText: { fontSize: 13, fontWeight: '700', color: colors.text },
  avgCard: {
    padding: 16,
    borderRadius: 22,
    backgroundColor: '#0D7A7C',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  avgLabel: { fontSize: 13, color: '#BDEBE8' },
  avgValue: { fontSize: 34, fontWeight: '800', color: '#FFFFFF', letterSpacing: -0.8 },
  avgChip: { backgroundColor: 'rgba(255,255,255,0.18)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill },
  avgChipText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF' },
  subjectRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  subjectName: { fontSize: 15, fontWeight: '700', color: colors.text, flexShrink: 1 },
  marks: { flexDirection: 'row', gap: 4, flexWrap: 'wrap' },
  mark: { minWidth: 24, paddingHorizontal: 3, height: 24, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  markText: { fontSize: 13, fontWeight: '800' },
  avg: { fontSize: 22, fontWeight: '800', letterSpacing: -0.4 },
  sectionTitle: { fontSize: 16, fontWeight: '800', letterSpacing: -0.2, color: colors.text, marginTop: 6 },
  essayBadge: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  essayBadgeText: { fontSize: 20, fontWeight: '800' },
  essayMeta: { fontSize: 12, fontWeight: '600', color: colors.muted },
  hwHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  due: { fontSize: 12, fontWeight: '700', color: colors.roseDeep },
  hwText: { fontSize: 14, color: colors.text, lineHeight: 20 },
  hwDesc: { fontSize: 13, color: colors.textMid, lineHeight: 18 },
}))
