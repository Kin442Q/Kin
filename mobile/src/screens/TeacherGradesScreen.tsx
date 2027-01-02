import { localizeCopy, uiLanguage, uiText } from '../i18n/uiText'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  Pressable,
  RefreshControl,
  View,
} from 'react-native'
import { Text, TextInput } from '../components/Text'
import dayjs from 'dayjs'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronUp, Plus, BookMarked, ListChecks, Lock, Search, X } from 'lucide-react-native'

import Screen from '../components/Screen'
import Card from '../components/Card'
import { ScreenHeading } from '../components/ui'
import BottomModal from '../components/BottomModal'
import Dropdown from '../components/Dropdown'
import ClassPicker from '../components/ClassPicker'
import EmptyState from '../components/EmptyState'
import { Field, Select } from '../components/Field'
import { colors, radius, shadow } from '../theme/colors'
import { themedStyles } from '../theme/themedStyles'
import { gradeTone } from '../lib/gradeStyle'
import { notify, notifyError } from '../lib/notify'
import LessonCalendar from '../components/LessonCalendar'
import { matchesName } from '../lib/studentSearch'
import { addDays, dayStatus, findLessonDay, lessonWeekdays, type LessonDayRules } from '../lib/lessonDays'
import { scheduleApi, type ScheduleLesson } from '../api/schedule'
import { useMyClasses } from '../lib/useMyClasses'
import FinalGradesList from '../components/FinalGradesList'
import SegmentedTabs from '../components/SegmentedTabs'
import TermGradeSheet from '../components/TermGradeSheet'
import Btn from '../components/Btn'
import { termGradesApi, type TermGradeItem } from '../api/termGrades'
import { studentsApi, type StudentDto } from '../api/students'
import { attendanceApi, type AttendanceStatus } from '../api/attendance'
import { absenceMark } from '../lib/absenceMarks'
import { byMonth, dayMarks, type DayMark } from '../lib/gradeMarks'
import { essayCaption, essayFormula, essayValue, formatGrade, isEssay } from '../lib/essayGrade'
import { hasFeature } from '../lib/features'
import { useAuthStore } from '../store/authStore'
import {
  schoolApi,
  type GradeDto,
  type GradeType,
  type SubjectDto,
  type TermDto,
} from '../api/school'

/** Что стоит в клетке пропуска: отметка за день или «не был на уроке» этого предмета. */
type JournalStatus = AttendanceStatus | 'LESSON'

/** Подпись для учителя: пропуск дня и пропуск урока должны отличаться. */
const absenceLabel = (status: JournalStatus) =>
  status === 'ABSENT' ? uiText('Не был весь день') : absenceMark(status).label

const TYPE_LABELS: Record<GradeType, string> = localizeCopy({
  CLASSWORK: 'Урок',
  HOMEWORK: 'ДЗ',
  CONTROL: 'Контр.',
  EXAM: 'Экзамен',
  PROJECT: 'Проект',
  OTHER: 'Другое',
})

/** Выбор в окне оценки. «Изложение» для сервера не тип, а две оценки (essayParts). */
type GradeKind = GradeType | 'ESSAY'

/** Что сохраняем из окна: одну оценку или две оценки изложения. */
type NewMark = { value: number; type: GradeType } | { essayParts: number[] }

/**
 * Журнал оценок. Начинается с выбора класса и предмета: пока они не выбраны, учеников нет —
 * так оценка не попадёт не тому классу. Показываются только классы и предметы, к которым
 * администратор открыл учителю доступ.
 */
export default function TeacherGradesScreen() {
  const today = useMemo(() => dayjs().format('YYYY-MM-DD'), [uiLanguage()])
  const { classes, loading: classesLoading, reload: reloadClasses } = useMyClasses()

  // Выбранные класс и предмет. Пока оба не выбраны, список учеников пуст.
  const [groupId, setGroupId] = useState<string | null>(null)
  const [activeSubjectId, setActiveSubjectId] = useState<string | null>(null)

  // Выбранный ученик: оценка с клавиатуры внизу ставится ему и выбор переходит к следующему.
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // Поиск по ФИО в списке класса
  const [query, setQuery] = useState('')
  // Чьи отметки раскрыты целиком; в остальных карточках видны только сегодняшние
  const [openedId, setOpenedId] = useState<string | null>(null)

  const [students, setStudents] = useState<StudentDto[]>([])
  const [subjects, setSubjects] = useState<SubjectDto[]>([])
  const [grades, setGrades] = useState<GradeDto[]>([])
  const [month, setMonth] = useState(dayjs().format('YYYY-MM'))
  const [terms, setTerms] = useState<TermDto[]>([])
  const [activeTermId, setActiveTermId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [studentsLoading, setStudentsLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  // Итоги четверти по выбранным классу и предмету: расчёт и оценки учителя (считает сервер).
  // key — для какого выбора они загружены: чужие данные не показываем.
  const [termGrades, setTermGrades] = useState<{
    key: string
    scaleMax: number
    byStudent: Record<string, TermGradeItem>
  } | null>(null)
  const termRequest = useRef(0)
  const [termStudent, setTermStudent] = useState<StudentDto | null>(null)

  // Пропуски класса за показанный период: отметки на весь день и «не был на уроке» выбранного предмета.
  const user = useAuthStore((s) => s.user)
  const attendanceOn = hasFeature(user, 'attendance')
  // «ученик|день» → отметка дня или LESSON:<предмет>, чтобы пропуск урока не показался в другом предмете
  const [absences, setAbsences] = useState<Record<string, string>>({})
  const absenceRequest = useRef(0)

  // Расписание выбранного класса: оценку и «не был» можно поставить только в день урока
  const [schedule, setSchedule] = useState<{ groupId: string; lessons: ScheduleLesson[]; failed: boolean } | null>(null)
  const scheduleRequest = useRef(0)
  const [calendarOpen, setCalendarOpen] = useState(false)

  // Быстрый ввод
  const [editingStudent, setEditingStudent] = useState<StudentDto | null>(null)
  const [date, setDate] = useState(today)
  const [type, setType] = useState<GradeKind>('CLASSWORK')
  // Изложение: две оценки и та, что сейчас заполняется
  const [parts, setParts] = useState<[number | null, number | null]>([null, null])
  const [slot, setSlot] = useState<0 | 1>(0)
  const [comment, setComment] = useState('')
  const [saving, setSaving] = useState(false)

  const group = classes.find((c) => c.id === groupId) ?? null
  const subject = subjects.find((s) => s.id === activeSubjectId) ?? null
  const ready = !!group && !!subject

  // «Журнал» — оценки по урокам, «Итоговые» — четверти, полугодия и год всего класса
  const termsOn = hasFeature(user, 'terms')
  const [view, setView] = useState<'journal' | 'finals'>('journal')
  const finals = termsOn && view === 'finals'
  const [finalsVersion, setFinalsVersion] = useState(0)

  // Предметы учителя и четверти. Сервер отдаёт учителю только открытые ему предметы.
  const reload = useCallback(async () => {
    try {
      const [subs, ts] = await Promise.all([
        schoolApi.listSubjects(),
        schoolApi.listTerms().catch(() => [] as TermDto[]),
      ])
      setSubjects(subs)
      setTerms(ts)
      // Выбранный предмет, которого больше нет в списке, сбрасываем
      setActiveSubjectId((cur) => (cur && subs.some((s) => s.id === cur) ? cur : subs.length === 1 ? subs[0].id : null))
      // авто-выбор текущей четверти
      if (ts.length) {
        const cur = await schoolApi.currentTerm().catch(() => null)
        if (cur) setActiveTermId((t) => t ?? cur.id)
      }
    } catch (e) {
      notifyError(e, { fallback: uiText("Не удалось загрузить предметы"), retry: () => void reload() })
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  // Единственный класс выбираем сам: перепутать нечего
  useEffect(() => {
    if (classes.length === 1) setGroupId((cur) => cur ?? classes[0].id)
    else if (groupId && !classes.some((c) => c.id === groupId)) setGroupId(null)
  }, [classes, groupId])

  // Ученики выбранного класса
  const loadStudents = useCallback(async () => {
    if (!groupId) {
      setStudents([])
      return
    }
    try {
      setStudentsLoading(true)
      setStudents(await studentsApi.list({ status: 'ACTIVE', groupId }))
    } catch (e) {
      notifyError(e, { fallback: uiText("Не удалось загрузить учеников"), retry: () => void loadStudents() })
    } finally {
      setStudentsLoading(false)
    }
  }, [groupId])

  useEffect(() => {
    setSelectedId(null)
    setEditingStudent(null)
    setQuery('')
    void loadStudents()
  }, [loadStudents])

  useEffect(() => {
    setSelectedId(null)
  }, [activeSubjectId])

  // Диапазон дат: четверть или месяц
  const range = useMemo(() => {
    const term = terms.find((t) => t.id === activeTermId)
    if (term) {
      return {
        from: dayjs(term.startDate).format('YYYY-MM-DD'),
        to: dayjs(term.endDate).format('YYYY-MM-DD'),
      }
    }
    return {
      from: dayjs(month + '-01').format('YYYY-MM-DD'),
      to: dayjs(month + '-01').endOf('month').format('YYYY-MM-DD'),
    }
  }, [terms, activeTermId, month, uiLanguage()])

  // Другой класс, предмет или период — раскрытый список отметок закрываем
  useEffect(() => {
    setOpenedId(null)
  }, [groupId, activeSubjectId, range.from, range.to])

  const reloadGrades = useCallback(async () => {
    if (!activeSubjectId || !groupId) {
      setGrades([])
      return
    }
    try {
      const g = await schoolApi.listGrades({
        subjectId: activeSubjectId,
        from: range.from,
        to: range.to,
      })
      setGrades(g)
    } catch (e) {
      notifyError(e, { retry: () => void reloadGrades() })
    }
  }, [activeSubjectId, groupId, range.from, range.to])

  useEffect(() => {
    void reloadGrades()
  }, [reloadGrades])

  const termKey =
    activeTermId && activeSubjectId && groupId ? `${activeTermId}|${activeSubjectId}|${groupId}` : null
  const termData = termGrades && termGrades.key === termKey ? termGrades : null

  const reloadTermGrades = useCallback(async () => {
    if (!activeTermId || !activeSubjectId || !groupId) return
    // Отвечает только последний запрос: старый ответ не должен затереть свежий
    const request = ++termRequest.current
    try {
      const r = await termGradesApi.list({ termId: activeTermId, subjectId: activeSubjectId, groupId })
      if (request !== termRequest.current) return
      setTermGrades({
        key: `${activeTermId}|${activeSubjectId}|${groupId}`,
        scaleMax: r.scaleMax,
        byStudent: Object.fromEntries(r.items.map((i) => [i.studentId, i])),
      })
    } catch (e) {
      if (request !== termRequest.current) return
      setTermGrades(null)
      notifyError(e, { fallback: uiText("Не удалось загрузить итоги четверти"), retry: () => void reloadTermGrades() })
    }
  }, [activeTermId, activeSubjectId, groupId])

  useEffect(() => {
    setTermStudent(null)
    void reloadTermGrades()
  }, [reloadTermGrades])

  const reloadAbsences = useCallback(async () => {
    if (!attendanceOn || !groupId) {
      setAbsences({})
      return
    }
    // Отвечает только последний запрос: старый ответ не должен затереть свежую отметку
    const request = ++absenceRequest.current
    try {
      const list = await attendanceApi.absences(groupId, range.from, range.to, activeSubjectId ?? undefined)
      if (request !== absenceRequest.current) return
      setAbsences(
        Object.fromEntries(
          list.map((a) => [
            `${a.studentId}|${a.date.slice(0, 10)}`,
            a.lesson ? `LESSON:${activeSubjectId}` : a.status,
          ]),
        ),
      )
    } catch (e) {
      if (request !== absenceRequest.current) return
      notifyError(e, { retry: () => void reloadAbsences() })
    }
  }, [attendanceOn, groupId, activeSubjectId, range.from, range.to])

  useEffect(() => {
    void reloadAbsences()
  }, [reloadAbsences])

  const loadSchedule = useCallback(async () => {
    if (!groupId) return
    // Отвечает только последний запрос: расписание другого класса не должно подмениться
    const request = ++scheduleRequest.current
    try {
      const list = await scheduleApi.list(groupId)
      if (request !== scheduleRequest.current) return
      setSchedule({ groupId, lessons: list.filter((l) => l.groupId === groupId), failed: false })
    } catch {
      // Раздел расписания выключен или нет связи: дни не проверить, об этом сказано под календарём
      if (request === scheduleRequest.current) setSchedule({ groupId, lessons: [], failed: true })
    }
  }, [groupId])

  useEffect(() => {
    void loadSchedule()
  }, [loadSchedule])

  const applyTermGrade = (item: TermGradeItem) => {
    termRequest.current++
    setTermGrades((prev) =>
      prev && prev.key === termKey ? { ...prev, byStudent: { ...prev.byStudent, [item.studentId]: item } } : prev,
    )
  }

  const gradesByStudent = useMemo(() => {
    const map: Record<string, GradeDto[]> = {}
    for (const g of grades) {
      if (!map[g.studentId]) map[g.studentId] = []
      map[g.studentId].push(g)
    }
    return map
  }, [grades, uiLanguage()])

  const shownAbsences = useMemo(() => {
    const map: Record<string, JournalStatus> = {}
    for (const [key, value] of Object.entries(absences)) {
      if (!value.startsWith('LESSON:')) map[key] = value as AttendanceStatus
      else if (value === `LESSON:${activeSubjectId}`) map[key] = 'LESSON'
    }
    return map
  }, [absences, activeSubjectId])

  const absencesByStudent = useMemo(() => {
    const map: Record<string, Array<{ day: string; status: JournalStatus }>> = {}
    for (const [key, status] of Object.entries(shownAbsences).sort(([a], [b]) => a.localeCompare(b))) {
      const [studentId, day] = key.split('|')
      ;(map[studentId] ||= []).push({ day, status })
    }
    return map
  }, [shownAbsences, uiLanguage()])

  const statusOn = (studentId: string, day: string): JournalStatus | undefined => shownAbsences[`${studentId}|${day}`]
  const hasGradeOn = (studentId: string, day: string) =>
    (gradesByStudent[studentId] ?? []).some((g) => g.date.slice(0, 10) === day)

  const avgByStudent = useMemo(() => {
    const map: Record<string, number> = {}
    for (const [sid, list] of Object.entries(gradesByStudent)) {
      const sum = list.reduce((s, g) => s + g.value, 0)
      map[sid] = list.length ? Number((sum / list.length).toFixed(1)) : 0
    }
    return map
  }, [gradesByStudent, uiLanguage()])

  // Пока расписание грузится, ничего не сохраняем: иначе оценка успела бы уйти в день без урока
  const scheduleLoading = !!groupId && schedule?.groupId !== groupId
  const rules = useMemo<LessonDayRules>(() => {
    const inClass = new Set(students.map((x) => x.id))
    return {
      today,
      weekdays:
        schedule && schedule.groupId === groupId && activeSubjectId
          ? lessonWeekdays(schedule.lessons, activeSubjectId)
          : null,
      terms,
      graded: new Set(grades.filter((g) => inClass.has(g.studentId)).map((g) => g.date.slice(0, 10))),
    }
  }, [today, schedule, groupId, activeSubjectId, terms, grades, students])

  const visibleStudents = useMemo(() => students.filter((x) => matchesName(x, query)), [students, query])
  // Клавиатура только для ученика, которого видно: иначе поиск спрятал бы его, а оценка ушла бы ему
  const shownId = visibleStudents.some((x) => x.id === selectedId) ? selectedId : null

  /** Окно оценки. Дата — сегодня; если сегодня урока нет, сразу открываем календарь. */
  const openGrade = (student: StudentDto) => {
    setEditingStudent(student)
    setDate(today)
    setCalendarOpen(!scheduleLoading && dayStatus(today, rules) !== 'ok')
    setType('CLASSWORK')
    setParts([null, null])
    setSlot(0)
    setComment('')
  }

  /** Оценка за дату вне показанной четверти или месяца не появится в списке — говорим, что она сохранилась. */
  const noticeOutOfRange = (day: string) => {
    if (day >= range.from && day <= range.to) return
    notify.success(
      uiText("Сохранено за {0}", dayjs(day).format('D MMMM')),
      uiText("Эта дата вне показанной четверти или месяца."),
    )
  }

  /** Ставит оценку из окна текущему editingStudent. */
  const saveFromModal = async (mark: NewMark) => {
    if (!editingStudent || !activeSubjectId || !ready) return
    if (scheduleLoading || dayStatus(date, rules) !== 'ok') return
    if (hasGradeOn(editingStudent.id, date)) return
    setSaving(true)
    try {
      await schoolApi.createGrade({
        studentId: editingStudent.id,
        subjectId: activeSubjectId,
        ...mark,
        date,
        comment: comment.trim() || undefined,
      })
      setEditingStudent(null)
      setComment('')
      setType('CLASSWORK')
      noticeOutOfRange(date)
      void reloadGrades()
      void reloadTermGrades()
    } catch (e) {
      notifyError(e)
    } finally {
      setSaving(false)
    }
  }

  /** Кнопка в окне: обычная оценка сохраняется сразу, для изложения заполняет одну из двух. */
  const pressKey = (value: number) => {
    if (type !== 'ESSAY') {
      void saveFromModal({ value, type })
      return
    }
    const next: [number | null, number | null] = slot === 0 ? [value, parts[1]] : [parts[0], value]
    setParts(next)
    setSlot(slot === 0 || next[0] !== null ? 1 : 0)
  }

  /** Оценка с клавиатуры: сегодняшняя оценка за урок выбранному ученику, затем — следующий по списку. */
  const padSave = async (value: number) => {
    if (!selectedId || !activeSubjectId || !ready) return
    if (scheduleLoading || dayStatus(today, rules) !== 'ok') return
    if (hasGradeOn(selectedId, today)) return
    setSaving(true)
    try {
      await schoolApi.createGrade({
        studentId: selectedId,
        subjectId: activeSubjectId,
        value,
        type: 'CLASSWORK',
        date: today,
      })
      await reloadGrades()
      void reloadTermGrades()
      selectNext(selectedId)
    } catch (e) {
      notifyError(e)
    } finally {
      setSaving(false)
    }
  }

  /** «Не был» на урок (только этот предмет) или на весь день (посещаемость) — и снятие отметки. */
  const markAttendance = async (studentId: string, day: string, scope: 'day' | 'lesson', absent: boolean) => {
    if (scope === 'lesson' && !activeSubjectId) return false
    setSaving(true)
    try {
      if (scope === 'lesson') {
        await attendanceApi.markLesson({ studentId, subjectId: activeSubjectId!, date: day, absent })
      } else {
        await attendanceApi.mark({ studentId, date: day, status: absent ? 'ABSENT' : 'PRESENT' })
      }
      setAbsences((prev) => {
        const next = { ...prev }
        if (absent) next[`${studentId}|${day}`] = scope === 'lesson' ? `LESSON:${activeSubjectId}` : 'ABSENT'
        else delete next[`${studentId}|${day}`]
        return next
      })
      void reloadAbsences()
      return true
    } catch (e) {
      notifyError(e, { title: uiText("Не сохранилось") })
      return false
    } finally {
      setSaving(false)
    }
  }

  /** Следующий по списку после отмеченного (как после оценки с клавиатуры). */
  const selectNext = (studentId: string) => {
    // При поиске дальше по списку не идём: искали конкретного ученика, следующий нажим не должен уйти другому
    if (query.trim()) {
      setSelectedId(null)
      return
    }
    const i = students.findIndex((s) => s.id === studentId)
    setSelectedId(students[Math.min(i + 1, students.length - 1)]?.id ?? studentId)
  }

  /** «Не был сегодня» с клавиатуры внизу. */
  const padAbsent = async (scope: 'day' | 'lesson') => {
    if (!selectedId || !ready) return
    if (scheduleLoading || dayStatus(today, rules) !== 'ok') return
    if (hasGradeOn(selectedId, today)) {
      Alert.alert(uiText("Не был"), uiText("За этот день уже есть оценка, поэтому «не был» поставить нельзя."))
      return
    }
    if (await markAttendance(selectedId, today, scope, true)) selectNext(selectedId)
  }

  const removeAbsence = (studentId: string, day: string, status: JournalStatus) =>
    markAttendance(studentId, day, status === 'LESSON' ? 'lesson' : 'day', false)

  /** «Не был» из окна оценки — за выбранный в нём день. */
  const absentFromModal = async (scope: 'day' | 'lesson') => {
    if (!editingStudent || !(await markAttendance(editingStudent.id, date, scope, true))) return
    setEditingStudent(null)
    noticeOutOfRange(date)
  }

  const confirmClearAbsence = (student: StudentDto, day: string, status: JournalStatus) => {
    Alert.alert(
      `${student.firstName} ${student.lastName} · ${dayjs(day).format('D MMM')}`,
      `${absenceLabel(status)}. ${
        status === 'LESSON'
          ? uiText("Если убрать отметку, ученик будет считаться присутствующим на этом уроке. После этого можно поставить оценку.")
          : uiText("Если убрать отметку, ученик будет считаться присутствующим весь этот день. После этого можно поставить оценку.")
      }`,
      [
        { text: uiText("Отмена"), style: 'cancel' },
        { text: uiText("Убрать отметку"), onPress: () => void removeAbsence(student.id, day, status) },
      ],
    )
  }

  const removeGrade = (g: GradeDto) => {
    Alert.alert(
      uiText("Оценка") + formatGrade(g.value),
      `${isEssay(g) ? essayCaption(g) : TYPE_LABELS[g.type]} · ${dayjs(g.date).format('D MMM')}${g.comment ? '\n«' + g.comment + '»' : ''}`,
      [
        { text: uiText("Отмена"), style: 'cancel' },
        {
          text: uiText("Удалить"),
          style: 'destructive',
          onPress: async () => {
            try {
              await schoolApi.deleteGrade(g.id)
              void reloadGrades()
              void reloadTermGrades()
            } catch (e) {
              notifyError(e)
            }
          },
        },
      ],
    )
  }

  if (loading || classesLoading) {
    return (
      <Screen>
        <View style={styles.loader}>
          <ActivityIndicator color={colors.primary} />
        </View>
      </Screen>
    )
  }

  const noAccess = classes.length === 0
  const noSubjects = subjects.length === 0

  // Отсутствующему оценку не ставим (как в веб-журнале): сначала снимают отметку.
  const padStatus = selectedId ? statusOn(selectedId, today) : undefined
  const modalStatus = editingStudent ? statusOn(editingStudent.id, date) : undefined
  const modalAbsentBlock =
    editingStudent && hasGradeOn(editingStudent.id, date)
      ? uiText("За этот день уже есть оценка, поэтому «не был» поставить нельзя.")
      : null
  // Одна оценка в день: вторую за тот же день не ставим — сначала удаляют прежнюю (сервер тоже не примет).
  const padGraded = !!selectedId && hasGradeOn(selectedId, today)
  const modalGraded = !!editingStudent && hasGradeOn(editingStudent.id, date)
  const alreadyGraded = uiText("За этот день уже есть оценка. Чтобы исправить, удалите её и поставьте новую.")

  // Дни без урока: клавиатура «за сегодня» и окно оценки молчат, пока не выбран день урока
  const todayState = dayStatus(today, rules)
  const todayBlock =
    scheduleLoading || todayState === 'ok'
      ? null
      : todayState === 'holiday'
        ? uiText("Сегодня каникулы. Выберите дату урока ниже.")
        : uiText("Сегодня по расписанию нет урока по этому предмету. Выберите дату урока ниже.")
  const padOff = saving || scheduleLoading || !!padStatus || !!todayBlock
  const keysOff = padOff || padGraded
  const dateState = dayStatus(date, rules)
  const dateBlock =
    scheduleLoading || dateState === 'ok'
      ? null
      : dateState === 'holiday'
        ? uiText("В этот день каникулы.")
        : uiText("В этот день по расписанию нет урока по этому предмету.")
  const dateOff = scheduleLoading || !!dateBlock
  const essay = type === 'ESSAY'
  const [first, second] = parts
  const prevLesson = findLessonDay(addDays(date, -1), -1, rules)
  const nextLesson = findLessonDay(addDays(date, 1), 1, rules)
  const calendarHint = schedule?.failed
    ? uiText("Не удалось проверить расписание, поэтому доступны все прошедшие дни, кроме воскресенья.")
    : !rules.weekdays
      ? uiText("Расписание этого предмета не заведено, поэтому доступны все прошедшие дни, кроме воскресенья.")
      : uiText("Серые дни — без урока по расписанию.")

  return (
    <Screen>
      <View style={styles.topBar}>
        <ScreenHeading
          eyebrow={ready ? `${group?.name} · ${subject?.name}` : dayjs().format('D MMMM')}
          title={uiText("Журнал оценок")}
        />
      </View>

      <FlatList
        data={ready && !finals ? visibleStudents : []}
        keyExtractor={(s) => s.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true)
              setFinalsVersion((v) => v + 1)
              void Promise.all([reload(), reloadClasses(), loadStudents(), reloadGrades(), reloadTermGrades(), reloadAbsences(), loadSchedule()])
            }}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          <View style={{ marginBottom: 12, gap: 14 }}>
            {termsOn && !noAccess && !noSubjects && (
              <SegmentedTabs
                tabs={[
                  { key: 'journal', label: uiText("Журнал") },
                  { key: 'finals', label: uiText("Итоговые оценки") },
                ]}
                value={view}
                onChange={setView}
              />
            )}

            {!noAccess && (
              <View>
                <Text style={styles.section}>{uiText("Класс")}</Text>
                <ClassPicker classes={classes} value={groupId} onChange={setGroupId} />
              </View>
            )}

            {!noSubjects && (
              <View>
                <Text style={styles.section}>{uiText("Предмет")}</Text>
                <View style={styles.chipRow}>
                  {subjects.map((s) => {
                    const on = s.id === activeSubjectId
                    return (
                      <Pressable
                        key={s.id}
                        onPress={() => setActiveSubjectId(on ? null : s.id)}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: on }}
                        style={[styles.subjectChip, on && styles.subjectChipOn]}
                      >
                        <View style={[styles.dot, { backgroundColor: s.color }]} />
                        <Text style={[styles.subjectText, on && styles.subjectTextOn]}>{s.name}</Text>
                      </Pressable>
                    )
                  })}
                </View>
              </View>
            )}

            {ready && !finals && terms.length > 0 && (
              <View>
                <Text style={styles.section}>{uiText("Четверть")}</Text>
                <Dropdown
                  value={activeTermId ?? '__month__'}
                  onChange={(v) => setActiveTermId(v === '__month__' ? null : v)}
                  options={[
                    { value: '__month__', label: uiText("По месяцу") },
                    ...terms.map((t) => ({ value: t.id, label: t.name })),
                  ]}
                />
                {termData ? (
                  <Text style={styles.termHint}>
                    {uiText("«Чет.» — итог четверти: залитый значок поставили вы, пунктирный — расчётный. Нажмите на него, чтобы изменить.")}
                  </Text>
                ) : !activeTermId ? (
                  // На каникулах текущей четверти нет — без подсказки итог негде найти
                  <Text style={styles.termHint}>
                    {uiText("Чтобы увидеть и поставить итог четверти, выберите четверть.")}
                  </Text>
                ) : null}
              </View>
            )}

            {ready && !finals && !activeTermId && (
              <View>
                <Text style={styles.section}>{uiText("Месяц")}</Text>
                <View style={styles.dayBar}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={uiText("Предыдущий месяц")}
                    onPress={() => setMonth(dayjs(month + '-01').subtract(1, 'month').format('YYYY-MM'))}
                    hitSlop={10}
                    style={styles.dayBtn}
                  >
                    <ChevronLeft size={20} color={colors.text} />
                  </Pressable>
                  <Text style={styles.dayLabel}>{dayjs(month + '-01').format('MMMM YYYY')}</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={uiText("Следующий месяц")}
                    onPress={() => setMonth(dayjs(month + '-01').add(1, 'month').format('YYYY-MM'))}
                    hitSlop={10}
                    style={styles.dayBtn}
                  >
                    <ChevronLeft size={20} color={colors.text} style={{ transform: [{ rotate: '180deg' }] }} />
                  </Pressable>
                </View>
              </View>
            )}

            {ready && students.length > 0 && (
              <View style={styles.search}>
                <Search size={18} color={colors.muted} />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder={uiText("Поиск по ФИО")}
                  placeholderTextColor={colors.muted}
                  autoCorrect={false}
                  returnKeyType="search"
                  accessibilityLabel={uiText("Поиск по ФИО")}
                  style={styles.searchInput}
                />
                {query ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={uiText("Очистить поиск")}
                    onPress={() => setQuery('')}
                    hitSlop={12}
                  >
                    <X size={18} color={colors.muted} />
                  </Pressable>
                ) : null}
              </View>
            )}
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
        renderItem={({ item }) => {
          const fullName = `${item.firstName} ${item.lastName}`.trim()
          const marks = dayMarks(gradesByStudent[item.id] ?? [], absencesByStudent[item.id] ?? [])
          const opened = openedId === item.id
          const pressMark = (mark: DayMark<GradeDto, JournalStatus>) => {
            if (mark.grade) removeGrade(mark.grade)
            else if (mark.status) confirmClearAbsence(item, mark.day, mark.status)
          }
          const avg = avgByStudent[item.id] ?? 0
          const selected = selectedId === item.id
          const initials = `${item.firstName[0] ?? ''}${item.lastName[0] ?? ''}`.toUpperCase()
          const term = termData?.byStudent[item.id]
          const termByTeacher = term?.source === 'TEACHER'
          const termTone = gradeTone(term?.value, termData?.scaleMax)
          return (
            <Pressable
              onPress={() => {
                // Убрать клавиатуру телефона, чтобы клавиатура оценок внизу была видна
                Keyboard.dismiss()
                setSelectedId(item.id)
              }}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={uiText("Выбрать: {0}", fullName)}
            >
              <Card padding={12} style={selected ? styles.cardOn : undefined}>
                <View style={styles.row}>
                  <View style={styles.initial}>
                    <Text style={styles.initialText}>{initials}</Text>
                  </View>
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <Text style={styles.name}>{fullName}</Text>
                    {marks.length === 0 && <Text style={styles.noGrade}>{uiText("нет оценок")}</Text>}
                  </View>

                  {avg > 0 && (
                    <View style={styles.avgBox}>
                      <Text style={styles.avgLabel}>{uiText("ср.")}</Text>
                      <Text style={[styles.avgValue, { color: gradeColor(Math.round(avg)) }]}>{avg.toFixed(1)}</Text>
                    </View>
                  )}

                  {term && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={uiText("Итог четверти: {0} — {1}", fullName, term.value ?? '—')}
                      onPress={() => setTermStudent(item)}
                      hitSlop={8}
                      style={styles.avgBox}
                    >
                      <Text style={styles.avgLabel}>{uiText("Чет.")}</Text>
                      <View
                        style={[
                          styles.termMark,
                          termByTeacher ? { backgroundColor: termTone.bg } : styles.termMarkCalculated,
                        ]}
                      >
                        <Text style={[styles.termMarkText, { color: termByTeacher ? termTone.fg : colors.text }]}>
                          {term.value ?? '—'}
                        </Text>
                      </View>
                    </Pressable>
                  )}

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={uiText("Добавить")}
                    onPress={() => openGrade(item)}
                    style={styles.addBtn}
                  >
                    <Plus size={18} color={colors.primaryDeep} />
                  </Pressable>
                </View>

                {marks.length > 0 && (
                  <View style={styles.marksBar}>
                    {/* В свёрнутой карточке только сегодняшнее: видно, что оценка сохранилась */}
                    {!opened &&
                      marks
                        .filter((mark) => mark.day === today)
                        .map((mark) => <MarkChip key={mark.key} mark={mark} onPress={() => pressMark(mark)} />)}
                    <Pressable
                      onPress={() => setOpenedId(opened ? null : item.id)}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: opened }}
                      hitSlop={8}
                      style={styles.marksToggle}
                    >
                      <Text style={styles.marksToggleText}>{opened ? uiText("Свернуть") : uiText("Все оценки")}</Text>
                      {opened ? <ChevronUp size={14} color={colors.text} /> : <ChevronDown size={14} color={colors.text} />}
                    </Pressable>
                  </View>
                )}

                {opened && marks.length > 0 && (
                  <View style={styles.allMarks}>
                    {byMonth(marks).map((part) => (
                      <View key={part.month}>
                        <Text style={styles.monthName}>{dayjs(part.month + '-01').format('MMMM')}</Text>
                        <View style={styles.markGrid}>
                          {part.marks.map((mark) => (
                            <MarkChip
                              key={mark.key}
                              mark={mark}
                              caption={dayjs(mark.day).format('DD.MM')}
                              onPress={() => pressMark(mark)}
                            />
                          ))}
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </Card>
            </Pressable>
          )
        }}
        ListEmptyComponent={
          noAccess ? (
            <EmptyState
              icon={<Lock size={34} color={colors.muted} />}
              title={uiText("Нет доступа к классам")}
              hint={uiText("Администратор ещё не открыл вам классы. Попросите его в разделе «Доступ учителей».")}
            />
          ) : noSubjects ? (
            <EmptyState
              icon={<BookMarked size={34} color={colors.muted} />}
              title={uiText("Нет доступа к предметам")}
              hint={uiText("Администратор ещё не открыл вам предметы. Попросите его в разделе «Доступ учителей».")}
            />
          ) : !ready ? (
            <EmptyState
              icon={<ListChecks size={34} color={colors.muted} />}
              title={!group ? uiText("Выберите класс") : uiText("Выберите предмет")}
              hint={uiText("Пока класс и предмет не выбраны, список учеников скрыт — так оценка не попадёт не тому классу.")}
            />
          ) : studentsLoading ? (
            <View style={styles.empty}>
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : finals && visibleStudents.length > 0 ? (
            <FinalGradesList
              groupId={group.id}
              subjectId={subject.id}
              subjectName={subject.name}
              students={visibleStudents}
              version={finalsVersion}
              onSaved={() => {
                // Итог виден и в журнале; недостающая четверть могла появиться
                void reloadTermGrades()
                schoolApi.listTerms().then(setTerms).catch(() => {})
              }}
            />
          ) : students.length > 0 ? (
            <EmptyState title={uiText("Никого не нашли")} />
          ) : (
            <EmptyState title={uiText("В этом классе пока никого нет")} />
          )
        }
      />

      {/* Клавиатура оценок: выбрали ученика — нажали оценку — она сохранилась, выбран следующий */}
      {ready && !finals && shownId && (
        <View style={styles.keypad}>
          <View style={styles.keypadHead}>
            <View style={{ flex: 1 }}>
              <Text style={styles.keypadFor} numberOfLines={2}>
                {uiText("Оценка для:")}{' '}
                <Text style={styles.keypadName}>
                  {(() => {
                    const s = students.find((x) => x.id === selectedId)
                    return s ? `${s.firstName} ${s.lastName}` : ''
                  })()}
                </Text>
              </Text>
              <Text style={styles.keypadFor} numberOfLines={1}>
                {`${group?.name} · ${subject?.name}`}
              </Text>
            </View>
            {/* Пока оценка сохраняется, не закрываем: после сохранения окно открылось бы снова у следующего */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={uiText("Закрыть")}
              disabled={saving}
              onPress={() => setSelectedId(null)}
              hitSlop={12}
              style={styles.dayBtn}
            >
              <X size={18} color={colors.text} />
            </Pressable>
          </View>
          {todayBlock ? <Text style={styles.keypadBlock}>{todayBlock}</Text> : null}
          {!todayBlock && padGraded ? <Text style={styles.keypadBlock}>{alreadyGraded}</Text> : null}
          <View style={styles.keys}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => {
              // Кнопки от 1 до 10, поэтому шкалу задаём сами: иначе 4 и 5 красились как отличные из пяти
              const tone = gradeTone(v, 10)
              return (
                <Pressable
                  key={v}
                  disabled={keysOff}
                  onPress={() => padSave(v)}
                  accessibilityRole="button"
                  accessibilityLabel={uiText("Оценка {0}", v)}
                  style={({ pressed }) => [
                    styles.key,
                    { backgroundColor: tone.bg, opacity: keysOff ? 0.5 : 1 },
                    pressed && { transform: [{ scale: 0.95 }] },
                  ]}
                >
                  <Text style={[styles.keyText, { color: tone.fg }]}>{v}</Text>
                </Pressable>
              )
            })}
          </View>
          {attendanceOn &&
            (padStatus ? (
              <Btn
                block
                size="sm"
                variant="secondary"
                disabled={saving}
                onPress={() => {
                  const s = students.find((x) => x.id === selectedId)
                  if (s) confirmClearAbsence(s, today, padStatus)
                }}
              >
                {uiText("{0} · убрать отметку", absenceLabel(padStatus))}
              </Btn>
            ) : (
              <View style={styles.absentRow}>
                <Btn size="sm" variant="secondary" style={styles.absentBtn} disabled={padOff} onPress={() => void padAbsent('lesson')}>
                  {uiText("Не был на уроке")}
                </Btn>
                <Btn size="sm" variant="secondary" style={styles.absentBtn} disabled={padOff} onPress={() => void padAbsent('day')}>
                  {uiText("Не был весь день")}
                </Btn>
              </View>
            ))}
          <Pressable
            onPress={() => {
              const s = students.find((x) => x.id === selectedId)
              if (s) openGrade(s)
            }}
            accessibilityRole="button"
          >
            <Text style={styles.more}>{uiText("Другая дата, тип или комментарий")}</Text>
          </Pressable>
        </View>
      )}

      <TermGradeSheet
        target={
          termStudent && termData && activeTermId && subject
            ? {
                termId: activeTermId,
                subjectId: subject.id,
                studentId: termStudent.id,
                studentName: `${termStudent.firstName} ${termStudent.lastName}`.trim(),
                subjectName: subject.name,
                termName: terms.find((t) => t.id === activeTermId)?.name ?? '',
              }
            : null
        }
        item={termStudent ? (termData?.byStudent[termStudent.id] ?? null) : null}
        scaleMax={termData?.scaleMax ?? 5}
        onClose={() => setTermStudent(null)}
        onSaved={applyTermGrade}
      />

      <BottomModal
        visible={!!editingStudent}
        onClose={() => setEditingStudent(null)}
        title={
          editingStudent
            ? uiText("Оценка · {0} {1}", editingStudent.firstName, editingStudent.lastName)
            : uiText("Оценка")
        }
      >
        {/* Дата: стрелки прыгают по дням уроков, нажатие на дату открывает календарь */}
        <View style={styles.modalDayBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={uiText("Предыдущий урок")}
            disabled={scheduleLoading || !prevLesson}
            onPress={() => prevLesson && setDate(prevLesson)}
            hitSlop={8}
            style={[styles.dayBtn, !prevLesson && styles.dayBtnOff]}
          >
            <ChevronLeft size={18} color={colors.text} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={uiText("Выбрать дату в календаре")}
            accessibilityState={{ expanded: calendarOpen }}
            onPress={() => setCalendarOpen((open) => !open)}
            style={styles.modalDayPick}
          >
            <CalendarDays size={16} color={colors.primaryDeep} />
            <Text style={styles.modalDayLabel}>
              {dayjs(date).format('dd, D MMMM')}
              {date === today ? uiText("· сегодня") : ''}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={uiText("Следующий урок")}
            disabled={scheduleLoading || !nextLesson}
            onPress={() => nextLesson && setDate(nextLesson)}
            hitSlop={8}
            style={[styles.dayBtn, !nextLesson && styles.dayBtnOff]}
          >
            <ChevronLeft size={18} color={colors.text} style={{ transform: [{ rotate: '180deg' }] }} />
          </Pressable>
        </View>

        {calendarOpen && (
          <View style={{ gap: 6 }}>
            <LessonCalendar
              value={date}
              today={today}
              isDisabled={(day) => scheduleLoading || dayStatus(day, rules) !== 'ok'}
              onSelect={(day) => {
                setDate(day)
                setCalendarOpen(false)
              }}
            />
            <Text style={styles.gradePadLabel}>{calendarHint}</Text>
          </View>
        )}
        {dateBlock ? <Text style={styles.keypadBlock}>{dateBlock}</Text> : null}

        <Select<GradeKind>
          label={uiText("Тип")}
          value={type}
          onChange={setType}
          options={[
            { value: 'CLASSWORK', label: uiText("Урок") },
            { value: 'HOMEWORK', label: uiText("ДЗ") },
            { value: 'CONTROL', label: uiText("Контр.") },
            { value: 'EXAM', label: uiText("Экзамен") },
            { value: 'PROJECT', label: uiText("Проект") },
            { value: 'OTHER', label: uiText("Другое") },
            { value: 'ESSAY', label: uiText("Изложение") },
          ]}
          columns={3}
        />

        <Field
          label={uiText("Комментарий (необязательно)")}
          value={comment}
          onChangeText={setComment}
          placeholder={uiText("За что")}
        />

        {essay && (
          <View style={styles.essayRow}>
            {([0, 1] as const).map((i) => (
              <Pressable
                key={i}
                accessibilityRole="button"
                accessibilityState={{ selected: slot === i }}
                accessibilityLabel={`${uiText("Оценка {0}", i + 1)}: ${parts[i] ?? '—'}`}
                onPress={() => setSlot(i)}
                style={[styles.essaySlot, slot === i && styles.essaySlotOn]}
              >
                <Text style={styles.essaySlotLabel}>{uiText("Оценка {0}", i + 1)}</Text>
                <Text style={styles.essaySlotValue}>{parts[i] ?? '—'}</Text>
              </Pressable>
            ))}
          </View>
        )}

        {/* Большие кнопки оценок: обычная сохраняется сразу, изложение — кнопкой ниже */}
        {essay && first !== null && second !== null && !modalGraded ? (
          <Text style={styles.essayFormula}>{essayFormula(first, second)}</Text>
        ) : (
          <Text style={styles.gradePadLabel}>
            {modalGraded
              ? alreadyGraded
              : essay
                ? uiText("Нажмите две оценки: за изложение выйдет их среднее.")
                : uiText("Нажмите оценку — она сразу сохранится")}
          </Text>
        )}
        <View style={styles.gradePad}>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => (
            <Pressable
              key={v}
              disabled={saving || dateOff || !!modalStatus || modalGraded}
              onPress={() => pressKey(v)}
              style={({ pressed }) => [
                styles.gradeKey,
                {
                  backgroundColor: gradeFill(v),
                  opacity: saving || dateOff || modalStatus || modalGraded ? 0.5 : pressed ? 0.8 : 1,
                },
                pressed && { transform: [{ scale: 0.95 }] },
              ]}
            >
              <Text style={styles.gradeKeyText}>{v}</Text>
            </Pressable>
          ))}
        </View>

        {essay && first !== null && second !== null && (
          <Btn
            block
            disabled={saving || dateOff || !!modalStatus || modalGraded}
            onPress={() => void saveFromModal({ essayParts: [first, second] })}
          >
            {uiText("Поставить {0}", formatGrade(essayValue(first, second)))}
          </Btn>
        )}

        {attendanceOn && editingStudent && (
          <View style={{ gap: 6 }}>
            {modalStatus ? (
              <Btn
                block
                variant="secondary"
                disabled={saving}
                onPress={() => void removeAbsence(editingStudent.id, date, modalStatus)}
              >
                {uiText("{0} · убрать отметку", absenceLabel(modalStatus))}
              </Btn>
            ) : (
              <>
                <Btn
                  block
                  variant="danger"
                  disabled={saving || dateOff || !!modalAbsentBlock}
                  onPress={() => void absentFromModal('lesson')}
                >
                  {uiText("Не был на уроке")}
                </Btn>
                <Btn
                  block
                  variant="secondary"
                  disabled={saving || dateOff || !!modalAbsentBlock}
                  onPress={() => void absentFromModal('day')}
                >
                  {uiText("Не был весь день")}
                </Btn>
              </>
            )}
            <Text style={styles.gradePadLabel}>
              {modalStatus
                ? uiText("Пока ученик отмечен отсутствующим, оценку поставить нельзя.")
                : (modalAbsentBlock ?? uiText("«На уроке» — только по этому предмету, «весь день» — по всем. Родитель увидит отметку."))}
            </Text>
          </View>
        )}

        {saving && (
          <View style={{ alignItems: 'center', marginTop: 8 }}>
            <ActivityIndicator color={colors.primary} />
          </View>
        )}
      </BottomModal>
    </Screen>
  )
}

/** Одна отметка: оценка или буква пропуска, в раскрытом списке с датой. Нажатие — удалить оценку или снять пропуск. */
function MarkChip({
  mark,
  caption,
  onPress,
}: {
  mark: DayMark<GradeDto, JournalStatus>
  caption?: string
  onPress: () => void
}) {
  const absence = mark.status ? absenceMark(mark.status) : null
  const text = absence ? absence.letter : mark.grade ? formatGrade(mark.grade.value) : ''
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${absence ? absence.label : text}, ${dayjs(mark.day).format('D MMMM')}`}
      hitSlop={caption ? undefined : 8}
      style={caption ? styles.markCell : undefined}
    >
      <View style={[styles.gradeBubble, { backgroundColor: absence ? absence.color : gradeFill(mark.grade?.value ?? 0) }]}>
        <Text style={styles.gradeBubbleText}>{text}</Text>
      </View>
      {caption ? <Text style={styles.markDate}>{caption}</Text> : null}
    </Pressable>
  )
}

/** Цвет числа на фоне карточки (средний балл): в тёмной теме светлый, в светлой тёмный. */
function gradeColor(v: number): string {
  if (v >= 9) return colors.primaryDeep
  if (v >= 7) return colors.primary
  if (v >= 4) return colors.yellowDeep
  return colors.roseDeep
}

/**
 * Фон кружка и кнопки с белой цифрой. Цвета одни для обеих тем: «глубокие» цвета палитры
 * в тёмной теме светлые, и белая цифра на них не читалась.
 */
function gradeFill(v: number): string {
  if (v >= 9) return '#075B5D'
  if (v >= 7) return '#0D7A7C'
  if (v >= 4) return '#7A5200'
  return '#B8431F'
}

const styles = themedStyles(() => ({
  loader: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 8,
  },
  list: { padding: 16, paddingBottom: 40 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    backgroundColor: colors.field,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  searchInput: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text, paddingVertical: 11 },
  section: {
    fontSize: 12,
    color: colors.muted,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 6,
    marginLeft: 2,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  subjectChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.field,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  subjectChipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  dot: { width: 10, height: 10, borderRadius: 5 },
  subjectText: { fontSize: 14, fontWeight: '700', color: colors.text },
  subjectTextOn: { color: colors.onPrimary },
  dayBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surfaceSolid,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    paddingHorizontal: 10,
    paddingVertical: 8,
    ...shadow.sm,
  },
  dayBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
  },
  dayLabel: { fontSize: 14, fontWeight: '800', color: colors.text },
  row: { flexDirection: 'row', alignItems: 'center' },
  name: { fontSize: 14, fontWeight: '700', color: colors.text },
  // отступ слева — под именем, а не под инициалами
  marksBar: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 6, marginLeft: 50 },
  marksToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: colors.surfaceAlt,
  },
  // без запаса Android над и под буквами: иначе подпись и стрелка стоят на разной высоте
  marksToggleText: { fontSize: 12, lineHeight: 16, includeFontPadding: false, fontWeight: '700', color: colors.text },
  allMarks: { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.borderSoft, gap: 10 },
  monthName: { fontSize: 12, fontWeight: '700', color: colors.muted, textTransform: 'capitalize', marginBottom: 6 },
  markGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  markCell: { alignItems: 'center', minWidth: 38 },
  markDate: { fontSize: 10, color: colors.muted, marginTop: 2 },
  gradeBubble: {
    minWidth: 26,
    height: 26,
    borderRadius: 13,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gradeBubbleText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  noGrade: { fontSize: 12, color: colors.muted },
  avgBox: { alignItems: 'center', marginRight: 8, minWidth: 36 },
  avgLabel: { fontSize: 12, color: colors.muted, fontWeight: '700', textTransform: 'uppercase' },
  avgValue: { fontSize: 17, fontWeight: '800', letterSpacing: -0.5 },
  // итог четверти: залитый — поставил учитель, пунктирный — расчётный
  termMark: { minWidth: 28, height: 28, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  termMarkCalculated: { borderWidth: 2, borderStyle: 'dashed', borderColor: colors.primary },
  termMarkText: { fontSize: 15, fontWeight: '800' },
  termHint: { fontSize: 12, color: colors.muted, marginTop: 6, marginLeft: 2, lineHeight: 17 },
  addBtn: {
    width: 34,
    height: 34,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
  },
  empty: { paddingVertical: 60, alignItems: 'center', gap: 12 },
  // modal
  modalDayBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  modalDayLabel: { fontSize: 14, fontWeight: '700', color: colors.text },
  modalDayPick: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 36 },
  dayBtnOff: { opacity: 0.3 },
  keypadBlock: { fontSize: 13, fontWeight: '700', color: colors.roseDeep, textAlign: 'center' },
  gradePadLabel: {
    fontSize: 12,
    color: colors.muted,
    textAlign: 'center',
    marginTop: 4,
  },
  gradePad: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'center',
  },
  gradeKey: {
    width: 56,
    height: 56,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gradeKeyText: { color: '#fff', fontSize: 22, fontWeight: '800' },
  essayRow: { flexDirection: 'row', gap: 8 },
  essaySlot: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 4,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
  },
  essaySlotOn: { borderColor: colors.primary },
  essaySlotLabel: { fontSize: 12, fontWeight: '700', color: colors.muted },
  essaySlotValue: { fontSize: 22, fontWeight: '800', color: colors.text },
  essayFormula: { fontSize: 17, fontWeight: '800', color: colors.text, textAlign: 'center' },
  cardOn: { borderWidth: 2, borderColor: colors.primary, backgroundColor: colors.surfaceStrong },
  initial: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.avatarBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initialText: { fontSize: 13, fontWeight: '700', color: colors.text },
  // клавиатура оценок
  keypad: {
    marginHorizontal: 12,
    marginBottom: 8,
    padding: 12,
    borderRadius: 24,
    backgroundColor: colors.surfaceStrong,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    gap: 8,
    ...shadow.md,
  },
  keypadHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  absentRow: { flexDirection: 'row', gap: 8 },
  absentBtn: { flex: 1 },
  keypadFor: { fontSize: 13, fontWeight: '600', color: colors.textMid },
  keypadName: { color: colors.text, fontWeight: '800' },
  keys: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  key: {
    width: '18%',
    flexGrow: 1,
    height: 50,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyText: { fontSize: 22, fontWeight: '800' },
  more: { fontSize: 13, fontWeight: '700', color: colors.primaryDeep, textAlign: 'center', paddingVertical: 2 },
}))
