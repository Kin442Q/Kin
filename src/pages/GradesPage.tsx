import { localizeCopy, uiLanguage, uiText } from '../i18n/uiText'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  App as AntdApp,
  Avatar,
  Button,
  Card,
  Col,
  DatePicker,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Segmented,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd'
import { PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { GraduationCap } from 'lucide-react'
import { motion } from 'framer-motion'
import dayjs from 'dayjs'

import { SP, SproutPageHeader, SproutCard, SproutEmpty } from '../components/sprout'
import { useDataStore } from '../store/dataStore'
import TeacherNoAccess, { useIsTeacher, useTeacherWithoutClasses } from '../components/TeacherNoAccess'
import { useAuthStore } from '../store/authStore'
import { useFeature } from '../hooks/useFeature'
import { termsApi, type TermDto } from '../api/termsApi'
import { matchesName } from '../lib/studentSearch'
import { essayCaption, essayFormula, formatGrade, isEssay } from '../lib/essayGrade'
import { termGradesApi, type TermGradeItem } from '../api/termGradesApi'
import TermGradeModal from '../components/TermGradeModal'
import FinalGradesTable from '../components/FinalGradesTable'
import JournalSkeleton from '../components/JournalSkeleton'
import { http } from '../api'
import {
  extendToInclude,
  filterColumnsByRange,
  isNarrowed,
  resolveRange,
  storeRange,
  type DateRange,
  type StoredRange,
} from '../lib/gradeJournalRange'

const { Text } = Typography

type GradeType =
  | 'CLASSWORK'
  | 'HOMEWORK'
  | 'CONTROL'
  | 'EXAM'
  | 'PROJECT'
  | 'OTHER'

interface SubjectDto {
  id: string
  name: string
  color: string
}

interface GradeDto {
  id: string
  studentId: string
  subjectId: string
  value: number
  type: GradeType
  /** Изложение: две оценки, из которых получен итог; пусто — обычная оценка. */
  essayParts?: number[]
  date: string
  comment: string | null
  authorId: string
  subject?: { id: string; name: string; color: string }
  student?: { id: string; firstName: string; lastName: string }
  author?: { id: string; fullName: string }
}

const TYPE_LABELS: Record<GradeType, string> = localizeCopy({
  CLASSWORK: 'Урок',
  HOMEWORK: 'ДЗ',
  CONTROL: 'Контр.',
  EXAM: 'Экзамен',
  PROJECT: 'Проект',
  OTHER: 'Другое',
})

// «Изложение» — выбор в окне оценки. Для сервера это не тип, а две оценки (essayParts).
const ESSAY = 'ESSAY'

function gradeLabel(g: GradeDto): string {
  return isEssay(g) ? essayCaption(g) : TYPE_LABELS[g.type]
}

// Русские названия месяцев и коротких дней недели — без зависимости от
// глобальной локали dayjs (она по умолчанию английская).
const MONTHS_RU = localizeCopy([
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
])
const WD_SHORT = localizeCopy(['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']) // index = dayjs().day()

// Отметки отсутствия в ячейке журнала (буква + цвет + подпись).
const ABSENT_MARK: Record<string, { ch: string; color: string; label: string }> = localizeCopy({
  ABSENT: { ch: 'н', color: '#D2615B', get label() { return uiText("Не был весь день") } },
  LESSON: { ch: 'н', color: '#D2615B', get label() { return uiText("Не был на уроке") } },
  SICK: { ch: 'б', color: '#FFB020', get label() { return uiText("Болел") } },
  VACATION: { ch: 'у', color: '#3B8FBF', get label() { return uiText("Уважительная причина") } },
})

function gradeColor(v: number): string {
  if (v >= 9) return SP.primaryDeep
  if (v >= 7) return SP.primary
  if (v >= 5) return SP.yellowDeep
  if (v >= 4) return SP.yellowDeep
  return SP.danger
}

export default function GradesPage() {
  const { message } = AntdApp.useApp()
  // Оценки ставит и удаляет только учитель; директор и администратор школы журнал только смотрят.
  const canGrade = useAuthStore((s) => s.user?.role === 'TEACHER')
  const groups = useDataStore((s) => s.groups)
  const children = useDataStore((s) => s.children)

  const [subjects, setSubjects] = useState<SubjectDto[]>([])
  const [subjectsLoaded, setSubjectsLoaded] = useState(false)
  const isTeacher = useIsTeacher()
  const noClasses = useTeacherWithoutClasses()
  const noSubjects = isTeacher && subjectsLoaded && subjects.length === 0
  const [activeSubjectId, setActiveSubjectId] = useState<string | null>(null)
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null)
  // Предметы выбранного класса: в списке «Предмет» только то, что в этом классе идёт.
  // groupId — для какого класса список загружен: чужой список (прежнего класса) не показываем.
  const [classSubjects, setClassSubjects] = useState<{
    groupId: string
    items: SubjectDto[]
    failed: boolean
  } | null>(null)
  const [grades, setGrades] = useState<GradeDto[]>([])
  const [loading, setLoading] = useState(false)
  // Для какого выбора (предмет|с|по) оценки в `grades` уже загружены. Пока он не совпал с
  // текущим выбором, показываем заглушку-скелетон, а не оценки прежнего предмета.
  const [gradesKey, setGradesKey] = useState<string | null>(null)
  const gradesKeyRef = useRef<string | null>(null)
  const gradesRequest = useRef(0)
  const [search, setSearch] = useState('')
  // «Журнал» — оценки по урокам, «Итоговые» — четверти, полугодия и год всего класса
  const termsOn = useFeature('terms')
  const [view, setView] = useState<'journal' | 'finals'>('journal')
  const finals = termsOn && view === 'finals'
  const [finalsDirty, setFinalsDirty] = useState(false)

  // Учебные периоды (четверти) + выбранная четверть.
  const [terms, setTerms] = useState<TermDto[]>([])
  const [activeTermId, setActiveTermId] = useState<string | null>(null)

  // Расписание выбранного класса: дни недели уроков предмета (для колонок).
  const [scheduleItems, setScheduleItems] = useState<
    { dayOfWeek: number; subjectId?: string | null }[]
  >([])

  // Посещаемость по урокам: studentId → дата → статус.
  const [attendanceMap, setAttendanceMap] = useState<
    Record<string, Record<string, string>>
  >({})
  // «Не был» учитель ставит прямо из журнала: на урок (только этот предмет) или на весь день (посещаемость).
  // Пропуск урока лежит в attendanceMap как LESSON:<предмет>, чтобы не показаться в другом предмете.
  const attendanceOn = useFeature('attendance')
  const canMarkAbsent = canGrade && attendanceOn
  // После своей отметки перечитываем посещаемость: ранний ответ не должен её затереть.
  const [attendanceVersion, setAttendanceVersion] = useState(0)
  const [marking, setMarking] = useState(false)
  // Клетка с «н» / «б» / «у», по которой нажали, чтобы убрать отметку.
  const [absentTarget, setAbsentTarget] = useState<{
    studentId: string
    studentName: string
    date: string
    status: string
  } | null>(null)

  // Колонки-даты, добавленные вручную кнопкой «+ урок».
  const [extraDates, setExtraDates] = useState<string[]>([])

  // Диапазон дат, выбранный вручную («от какого числа показать журнал»).
  // null — показываем всю четверть.
  const [storedRange, setStoredRange] = useState<StoredRange | null>(null)

  // Итоги четверти по выбранным классу и предмету: расчёт и оценки учителя (считает сервер).
  // key — для какого выбора они загружены: чужие данные не показываем.
  const [termGrades, setTermGrades] = useState<{
    key: string
    scaleMax: number
    byStudent: Record<string, TermGradeItem>
  } | null>(null)
  const termRequest = useRef(0)
  // Для какого выбора (четверть|предмет|класс) итоги уже пришли или не пришли: пока не пришли,
  // в колонке «Чет.» показываем заглушку, а не прочерк.
  const [termSettledKey, setTermSettledKey] = useState<string | null>(null)
  const [termTarget, setTermTarget] = useState<{ studentId: string; studentName: string } | null>(null)

  // Modal
  const [editing, setEditing] = useState<{
    studentId: string
    studentName: string
    date?: string
  } | null>(null)
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const modalDate = Form.useWatch('date', form) as dayjs.Dayjs | undefined
  const essay = Form.useWatch('type', form) === ESSAY
  const part1 = Form.useWatch('part1', form) as number | null | undefined
  const part2 = Form.useWatch('part2', form) as number | null | undefined

  const journalRef = useRef<HTMLDivElement>(null)

  // Загружаем предметы и четверти (предмет НЕ выбираем автоматически).
  useEffect(() => {
    http
      .get<SubjectDto[]>('/v1/subjects')
      .then((r) => {
        setSubjects(r.data)
        setSubjectsLoaded(true)
      })
      .catch((e) =>
        message.error(e?.response?.data?.message || uiText("Не удалось загрузить предметы")),
      )
    termsApi.list().then(setTerms).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Смена класса: загружаем предметы этого класса. Выбранный предмет остаётся, только если
  // он идёт и в новом классе, иначе сбрасывается. Ошибку не прячем за «все предметы школы».
  useEffect(() => {
    if (!activeGroupId) {
      setClassSubjects(null)
      setActiveSubjectId(null)
      return
    }
    let stale = false
    http
      .get<SubjectDto[]>('/v1/subjects', { params: { groupId: activeGroupId } })
      .then((r) => {
        if (stale) return
        setClassSubjects({ groupId: activeGroupId, items: r.data, failed: false })
        setActiveSubjectId((cur) => (cur && r.data.some((s) => s.id === cur) ? cur : null))
      })
      .catch((e) => {
        if (stale) return
        setClassSubjects({ groupId: activeGroupId, items: [], failed: true })
        setActiveSubjectId(null)
        message.error(e?.response?.data?.message || uiText("Не удалось загрузить предметы"))
      })
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroupId])

  // Когда четверти загрузились — выбираем текущую (в которую попадает сегодня),
  // иначе последнюю.
  useEffect(() => {
    if (terms.length === 0) return
    if (activeTermId && terms.some((t) => t.id === activeTermId)) return
    const today = dayjs()
    const current = terms.find(
      (t) =>
        !today.isBefore(dayjs(t.startDate), 'day') &&
        !today.isAfter(dayjs(t.endDate), 'day'),
    )
    setActiveTermId((current ?? terms[terms.length - 1]).id)
  }, [terms, activeTermId])

  // Расписание выбранного класса (для колонок-уроков по предмету).
  useEffect(() => {
    if (!activeGroupId) {
      setScheduleItems([])
      return
    }
    http
      .get<{ dayOfWeek: number; subjectId?: string | null }[]>('/v1/schedule', {
        params: { groupId: activeGroupId },
      })
      .then((r) => setScheduleItems(r.data || []))
      .catch(() => setScheduleItems([]))
  }, [activeGroupId])

  const activeTerm = useMemo(
    () => terms.find((t) => t.id === activeTermId) ?? null,
    [terms, activeTermId, uiLanguage()],
  )

  // Диапазон журнала: вся выбранная четверть; если четвертей нет — текущий месяц.
  const fallbackMonth = useMemo(() => dayjs().format('YYYY-MM'), [uiLanguage()])
  const range = useMemo(() => {
    if (activeTerm) {
      return {
        start: dayjs(activeTerm.startDate),
        end: dayjs(activeTerm.endDate),
      }
    }
    const s = dayjs(fallbackMonth + '-01')
    return { start: s, end: s.endOf('month') }
  }, [activeTerm, fallbackMonth, uiLanguage()])

  const gradeRange = useMemo(
    () => ({
      from: range.start.format('YYYY-MM-DD'),
      to: range.end.format('YYYY-MM-DD'),
    }),
    [range, uiLanguage()],
  )

  // Границы выбранной четверти и диапазон дат, который показываем в журнале.
  const bounds = useMemo<DateRange>(
    () => ({ start: gradeRange.from, end: gradeRange.to }),
    [gradeRange],
  )
  const visibleRange = useMemo(() => resolveRange(storedRange, bounds), [storedRange, bounds])
  const narrowed = isNarrowed(visibleRange, bounds)

  // Смена четверти (или месяца без четвертей) сбрасывает даты на всю четверть.
  useEffect(() => {
    setStoredRange(null)
  }, [bounds.start, bounds.end])

  // Дни недели (1..7), когда идёт выбранный предмет — по расписанию класса.
  const subjectWeekdays = useMemo(() => {
    const set = new Set<number>()
    for (const it of scheduleItems) {
      if (it.subjectId && it.subjectId === activeSubjectId) set.add(it.dayOfWeek)
    }
    return set
  }, [scheduleItems, activeSubjectId, uiLanguage()])

  // Загружаем оценки за четверть
  const gradesWanted = activeSubjectId ? `${activeSubjectId}|${gradeRange.from}|${gradeRange.to}` : null
  // Оценки загружены именно для выбранного предмета и четверти (а не остались от прежнего).
  const gradesReady = gradesWanted !== null && gradesKey === gradesWanted

  const loadGrades = async () => {
    if (!activeSubjectId) return
    const key = `${activeSubjectId}|${gradeRange.from}|${gradeRange.to}`
    // Отвечает только последний запрос: поздний ответ прежнего предмета не затрёт свежий.
    const request = ++gradesRequest.current
    setLoading(true)
    try {
      const r = await http.get<GradeDto[]>('/v1/grades', {
        params: {
          subjectId: activeSubjectId,
          from: gradeRange.from,
          to: gradeRange.to,
        },
      })
      if (request !== gradesRequest.current) return
      setGrades(r.data)
      gradesKeyRef.current = key
      setGradesKey(key)
    } catch (e: any) {
      if (request !== gradesRequest.current) return
      // Другой предмет не загрузился — оценки прежнего под ним не оставляем.
      // Обновление после «поставить/удалить» (тот же выбор) не стираем.
      if (gradesKeyRef.current !== key) setGrades([])
      gradesKeyRef.current = key
      setGradesKey(key)
      message.error(e?.response?.data?.message || uiText("Не удалось загрузить оценки"))
    } finally {
      if (request === gradesRequest.current) setLoading(false)
    }
  }

  useEffect(() => {
    loadGrades()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSubjectId, gradeRange.from, gradeRange.to])

  const termKey =
    activeTermId && activeSubjectId && activeGroupId
      ? `${activeTermId}|${activeSubjectId}|${activeGroupId}`
      : null
  const termData = termGrades && termGrades.key === termKey ? termGrades : null

  const loadTermGrades = async () => {
    if (!termKey || !activeTermId || !activeSubjectId || !activeGroupId) return
    // Отвечает только последний запрос: старый ответ не должен затереть свежий.
    const request = ++termRequest.current
    try {
      const r = await termGradesApi.list({
        termId: activeTermId,
        subjectId: activeSubjectId,
        groupId: activeGroupId,
      })
      if (request !== termRequest.current) return
      setTermGrades({
        key: termKey,
        scaleMax: r.scaleMax,
        byStudent: Object.fromEntries(r.items.map((i) => [i.studentId, i])),
      })
      setTermSettledKey(termKey)
    } catch (e: any) {
      if (request !== termRequest.current) return
      setTermGrades(null)
      setTermSettledKey(termKey)
      message.error(e?.response?.data?.message || uiText("Не удалось загрузить итоги четверти"))
    }
  }
  // Итоги этой четверти и предмета ещё грузятся
  const termPending = !!termKey && termSettledKey !== termKey

  useEffect(() => {
    loadTermGrades()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [termKey])

  const applyTermGrade = (item: TermGradeItem) => {
    termRequest.current++
    setTermGrades((prev) =>
      prev && prev.key === termKey
        ? { ...prev, byStudent: { ...prev.byStudent, [item.studentId]: item } }
        : prev,
    )
  }

  const visibleChildren = useMemo(() => {
    let list = children
    if (activeGroupId) list = list.filter((c) => c.groupId === activeGroupId)
    return list.filter((c) => matchesName(c, search))
  }, [children, activeGroupId, search, uiLanguage()])

  const gradesByStudent = useMemo(() => {
    const map: Record<string, GradeDto[]> = {}
    for (const g of grades) {
      ;(map[g.studentId] ||= []).push(g)
    }
    return map
  }, [grades, uiLanguage()])

  // Средний балл ученика за четверть.
  const avgByStudent = useMemo(() => {
    const map: Record<string, number> = {}
    for (const [sid, list] of Object.entries(gradesByStudent)) {
      const sum = list.reduce((s, g) => s + g.value, 0)
      map[sid] = list.length ? Number((sum / list.length).toFixed(2)) : 0
    }
    return map
  }, [gradesByStudent, uiLanguage()])

  // Все уроки выбранной четверти по предмету:
  //  • даты по расписанию (дни недели предмета) в пределах четверти;
  //  • плюс даты, где уже есть оценки;
  //  • плюс вручную добавленные уроки.
  const inRange = (d: dayjs.Dayjs) =>
    !d.isBefore(range.start, 'day') && !d.isAfter(range.end, 'day')

  const termColumns = useMemo(() => {
    const set = new Set<string>()
    if (subjectWeekdays.size) {
      let d = range.start
      while (!d.isAfter(range.end, 'day')) {
        const dow = d.day() === 0 ? 7 : d.day()
        if (subjectWeekdays.has(dow)) set.add(d.format('YYYY-MM-DD'))
        d = d.add(1, 'day')
      }
    }
    for (const g of grades) {
      const gd = dayjs(g.date)
      if (inRange(gd)) set.add(gd.format('YYYY-MM-DD'))
    }
    for (const d of extraDates) {
      const dd = dayjs(d)
      if (inRange(dd)) set.add(d)
    }
    return Array.from(set).sort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjectWeekdays, grades, extraDates, range, uiLanguage()])

  // Колонки журнала = уроки четверти внутри выбранного диапазона дат. Средний
  // балл и оценка за четверть считаются по `grades` (вся четверть), а не по ним.
  const dateColumns = useMemo(
    () => filterColumnsByRange(termColumns, visibleRange),
    [termColumns, visibleRange],
  )

  // Группировка колонок-дат по месяцам — для верхней строки шапки.
  const monthGroups = useMemo(() => {
    const out: { key: string; label: string; dates: string[] }[] = []
    for (const d of dateColumns) {
      const key = d.slice(0, 7)
      let g = out[out.length - 1]
      if (!g || g.key !== key) {
        g = { key, label: MONTHS_RU[dayjs(d).month()], dates: [] }
        out.push(g)
      }
      g.dates.push(d)
    }
    return out
  }, [dateColumns, uiLanguage()])

  // Оценки «ученик → дата → список оценок».
  const gradesByStudentDate = useMemo(() => {
    const map: Record<string, Record<string, GradeDto[]>> = {}
    for (const g of grades) {
      const d = dayjs(g.date).format('YYYY-MM-DD')
      ;((map[g.studentId] ||= {})[d] ||= []).push(g)
    }
    return map
  }, [grades, uiLanguage()])

  // Отметки «не был» за показанные даты. Один запрос на весь период: раньше шёл запрос
  // на каждый урок (30–40 штук на каждую отметку), сервер упирался в лимит запросов,
  // а ответы с ошибкой молча считались «отметок нет», и все «н» пропадали из журнала.
  const firstDate = dateColumns[0]
  const lastDate = dateColumns[dateColumns.length - 1]
  useEffect(() => {
    if (!activeGroupId || !firstDate || !lastDate) {
      setAttendanceMap({})
      return
    }
    let cancelled = false
    http
      .get<{ studentId: string; date: string; status: string; lesson?: boolean }[]>('/v1/attendance/absences', {
        params: {
          groupId: activeGroupId,
          from: firstDate,
          to: lastDate,
          subjectId: activeSubjectId ?? undefined,
        },
      })
      .then((r) => {
        if (cancelled) return
        const map: Record<string, Record<string, string>> = {}
        for (const row of r.data || []) {
          ;(map[row.studentId] ||= {})[String(row.date).slice(0, 10)] = row.lesson
            ? `LESSON:${activeSubjectId}`
            : row.status
        }
        setAttendanceMap(map)
      })
      .catch(() => {
        // Не прочитали: показанные отметки остаются, а не пропадают.
        if (!cancelled) {
          message.warning({ content: uiText("Не удалось загрузить отметки «не был»"), key: 'absences-load' })
        }
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroupId, activeSubjectId, firstDate, lastDate, attendanceVersion])

  const absentStatusOf = (studentId: string, date: string): string | null => {
    const s = attendanceMap[studentId]?.[date]
    if (!s || s === 'PRESENT') return null
    if (s.startsWith('LESSON:')) return s === `LESSON:${activeSubjectId}` ? 'LESSON' : null
    return s
  }

  const addLessonDate = (d: string) => {
    setExtraDates((prev) => (prev.includes(d) ? prev : [...prev, d]))
    // Урок вне показанных дат — расширяем диапазон, чтобы колонка не пропала молча.
    setStoredRange((prev) =>
      storeRange(extendToInclude(resolveRange(prev, bounds), bounds, d), bounds),
    )
  }

  // Авто-прокрутка журнала: к последним урокам (вправо); если выбраны даты —
  // к их началу, чтобы журнал открывался «от нужного числа».
  useLayoutEffect(() => {
    const el = journalRef.current
    if (el && dateColumns.length > 0) {
      el.scrollLeft = narrowed ? 0 : el.scrollWidth
    }
  }, [
    dateColumns.length,
    activeSubjectId,
    activeGroupId,
    activeTermId,
    narrowed,
    visibleRange.start,
    visibleRange.end,
    // таблица появляется после скелетона — тогда тоже прокручиваем к последним урокам
    gradesReady,
  ])

  const openAdd = (studentId: string, studentName: string, date?: string) => {
    if (!canGrade) return
    setEditing({ studentId, studentName, date })
    form.resetFields()
    form.setFieldsValue({
      type: 'CLASSWORK',
      date: date ? dayjs(date) : dayjs(),
      value: 5,
    })
  }

  const submit = async () => {
    if (!editing || !activeSubjectId) return
    try {
      const v = await form.validateFields()
      setSaving(true)
      await http.post('/v1/grades', {
        studentId: editing.studentId,
        subjectId: activeSubjectId,
        ...(v.type === ESSAY
          ? { essayParts: [Number(v.part1), Number(v.part2)] }
          : { value: Number(v.value), type: v.type }),
        date: dayjs(v.date).format('YYYY-MM-DD'),
        comment: v.comment || undefined,
      })
      message.success(uiText("Оценка поставлена"))
      setEditing(null)
      await Promise.all([loadGrades(), loadTermGrades()])
    } catch (e: any) {
      if (e?.errorFields) return
      message.error(e?.response?.data?.message || uiText("Ошибка"))
    } finally {
      setSaving(false)
    }
  }

  // scope: «весь день» пишется в посещаемость, «урок» — только в этот предмет.
  const markAttendance = async (
    studentId: string,
    date: string,
    scope: 'day' | 'lesson',
    absent: boolean,
  ) => {
    try {
      setMarking(true)
      if (scope === 'lesson') {
        await http.post('/v1/attendance/lesson', { studentId, subjectId: activeSubjectId, date, absent })
      } else {
        await http.post('/v1/attendance/mark', { studentId, date, status: absent ? 'ABSENT' : 'PRESENT' })
      }
      const shown = !absent ? 'PRESENT' : scope === 'lesson' ? `LESSON:${activeSubjectId}` : 'ABSENT'
      setAttendanceMap((prev) => ({ ...prev, [studentId]: { ...prev[studentId], [date]: shown } }))
      addLessonDate(date)
      setAttendanceVersion((v) => v + 1)
      message.success(
        !absent
          ? uiText("Отметка убрана")
          : scope === 'lesson'
            ? uiText("Отмечено: не был на уроке")
            : uiText("Отмечено: не был весь день"),
      )
      return true
    } catch (e: any) {
      message.error(e?.response?.data?.message || uiText("Не удалось отметить"))
      return false
    } finally {
      setMarking(false)
    }
  }

  // Почему «не был» на выбранную в окне дату поставить нельзя (null — можно).
  const modalDay = modalDate ? modalDate.format('YYYY-MM-DD') : null
  // Одна оценка в день: на выбранную дату уже стоит — вторую не ставим (сервер тоже не примет).
  const alreadyGraded = uiText("За этот день уже есть оценка. Чтобы исправить, удалите её и поставьте новую.")
  const modalGraded = !!editing && !!modalDay && !!gradesByStudentDate[editing.studentId]?.[modalDay]?.length
  const absentBlockReason =
    !editing || !modalDate || !modalDay
      ? null
      : modalDate.isAfter(dayjs(), 'day')
        ? uiText("«Не был» нельзя поставить на будущий день.")
        : gradesByStudentDate[editing.studentId]?.[modalDay]?.length
          ? uiText("За этот день уже есть оценка, поэтому «не был» поставить нельзя.")
          : null

  const markAbsentFromModal = async (scope: 'day' | 'lesson') => {
    if (!editing || !modalDay || absentBlockReason) return
    if (await markAttendance(editing.studentId, modalDay, scope, true)) setEditing(null)
  }

  const clearAbsentMark = async () => {
    if (!absentTarget) return
    const scope = absentTarget.status === 'LESSON' ? 'lesson' : 'day'
    if (await markAttendance(absentTarget.studentId, absentTarget.date, scope, false)) setAbsentTarget(null)
  }

  const removeGrade = async (g: GradeDto) => {
    try {
      await http.delete(`/v1/grades/${g.id}`)
      message.success(uiText("Удалено"))
      await Promise.all([loadGrades(), loadTermGrades()])
    } catch (e: any) {
      message.error(e?.response?.data?.message || uiText("Ошибка"))
    }
  }

  const activeSubject = subjects.find((s) => s.id === activeSubjectId)
  const ready = !!activeGroupId && !!activeSubjectId

  // Список «Предмет»: предметы выбранного класса. Пока они грузятся, оставляем уже выбранный
  // предмет в списке, чтобы вместо названия не мелькал его id.
  const classSubjectsLoaded = classSubjects !== null && classSubjects.groupId === activeGroupId
  const subjectsLoading = !!activeGroupId && !classSubjectsLoaded
  const subjectOptions: SubjectDto[] = classSubjectsLoaded
    ? classSubjects.items
    : activeSubject
      ? [activeSubject]
      : []
  const classWithoutSubjects = classSubjectsLoaded && !classSubjects.failed && classSubjects.items.length === 0

  // Значок в колонке «Чет.»: сплошной — поставил учитель, пунктирный — расчётный итог.
  const renderTermMark = (studentId: string, studentName: string) => {
    const item = termData?.byStudent[studentId]
    if (!item) return <span className="gj-term-mark">—</span>

    const byTeacher = item.source === 'TEACHER'
    const hint = byTeacher
      ? uiText("Поставил учитель, {0}", dayjs(item.date).format('DD.MM.YYYY')) +
        (item.calculated.value !== null ? ` · ${uiText("расчёт: {0}", item.calculated.value)}` : '')
      : item.source === 'SYSTEM'
        ? uiText("Расчётная: средний балл {0}, оценок: {1}", item.calculated.average, item.calculated.count)
        : item.calculated.reason === 'OUT_OF_SCALE'
          ? uiText("Есть оценки выше шкалы школы — расчёта нет")
          : uiText("Нет оценок — итога пока нет")
    const className = `gj-term-mark${byTeacher ? ' is-teacher' : item.value !== null ? ' is-system' : ''}`
    const style =
      item.value === null
        ? undefined
        : byTeacher
          ? { background: gradeColor(item.value) }
          : { color: gradeColor(item.value) }

    if (!canGrade) {
      return (
        <span className={className} style={style} title={hint}>
          {item.value ?? '—'}
        </span>
      )
    }
    return (
      <button
        type="button"
        className={className}
        style={style}
        title={hint}
        aria-label={uiText("Итог четверти: {0} — {1}", studentName, item.value ?? '—')}
        onClick={() => setTermTarget({ studentId, studentName })}
      >
        {item.value ?? '—'}
      </button>
    )
  }

  return (
    <div>
      <SproutPageHeader
        title={uiText("Журнал оценок")}
        icon={<GraduationCap size={22} strokeWidth={2} />}
        iconAccent="mint"
        description={uiText("Все уроки четверти по предмету · средний балл и оценка за четверть")}
      />

      {!canGrade && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={uiText("Журнал открыт только для просмотра")}
          description={uiText("Оценки ставит и удаляет учитель предмета.")}
        />
      )}

      {noClasses || noSubjects ? (
        <TeacherNoAccess missing={noClasses ? 'classes' : 'subjects'} />
      ) : subjects.length === 0 ? (
        <SproutCard>
          <SproutEmpty
            icon={<GraduationCap size={32} strokeWidth={1.8} />}
            title={uiText("Предметов пока нет")}
            description={uiText("Сначала создайте предметы в разделе «Предметы»")}
            minHeight={200}
          />
        </SproutCard>
      ) : (
        <>
          {termsOn && (
            <Segmented
              style={{ marginBottom: 12 }}
              value={view}
              disabled={finalsDirty}
              onChange={(v) => setView(v as 'journal' | 'finals')}
              options={[
                { value: 'journal', label: uiText("Журнал") },
                { value: 'finals', label: uiText("Итоговые оценки") },
              ]}
            />
          )}
          {/* Фильтры: класс · предмет · четверть · поиск · даты уроков */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
          >
            <Card className="glass" bordered={false} style={{ marginBottom: 12 }}>
              <Row gutter={[12, 12]} align="middle">
                <Col xs={24} sm={12} lg={6}>
                  <div style={{ fontSize: 11, color: SP.muted, fontWeight: 700, marginBottom: 4 }}>
                    {" " + uiText("КЛАСС") + " "}<span style={{ color: SP.danger }}>*</span>
                  </div>
                  <Select
                    showSearch
                    optionFilterProp="label"
                    style={{ width: '100%' }}
                    placeholder={uiText("Выберите класс")}
                    value={activeGroupId ?? undefined}
                    onChange={(v) => setActiveGroupId(v ?? null)}
                    options={groups.map((g) => ({ value: g.id, label: g.name }))}
                    disabled={finalsDirty}
                    status={!activeGroupId ? 'warning' : undefined}
                  />
                </Col>
                <Col xs={24} sm={12} lg={6}>
                  <div style={{ fontSize: 11, color: SP.muted, fontWeight: 700, marginBottom: 4 }}>
                    {" " + uiText("ПРЕДМЕТ") + " "}<span style={{ color: SP.danger }}>*</span>
                  </div>
                  <Select
                    showSearch
                    optionFilterProp="label"
                    style={{ width: '100%' }}
                    placeholder={activeGroupId ? uiText("Выберите предмет") : uiText("Сначала выберите класс")}
                    value={activeSubjectId ?? undefined}
                    onChange={(v) => setActiveSubjectId(String(v))}
                    // предметы зависят от класса: пока класс не выбран, выбирать нечего
                    disabled={!activeGroupId || finalsDirty}
                    loading={subjectsLoading}
                    status={activeGroupId && !activeSubjectId && !classWithoutSubjects ? 'warning' : undefined}
                    notFoundContent={uiText("В этом классе нет предметов")}
                    options={subjectOptions.map((s) => ({ value: s.id, label: s.name }))}
                    optionRender={(opt) => {
                      const s = subjectOptions.find((x) => x.id === opt.value)
                      return (
                        <Space size={6}>
                          <span
                            style={{
                              display: 'inline-block',
                              width: 9,
                              height: 9,
                              borderRadius: 4,
                              background: s?.color ?? SP.muted,
                            }}
                          />
                          {s?.name}
                        </Space>
                      )
                    }}
                  />
                </Col>
                <Col xs={24} sm={12} lg={6} style={finals ? { display: 'none' } : undefined}>
                  <div style={{ fontSize: 11, color: SP.muted, fontWeight: 700, marginBottom: 4 }}>
                    {" " + uiText("ЧЕТВЕРТЬ") + " "}</div>
                  <Select
                    style={{ width: '100%' }}
                    placeholder={terms.length ? uiText("Выберите четверть") : uiText("Четвертей нет")}
                    value={activeTermId ?? undefined}
                    onChange={(v) => setActiveTermId(v ?? null)}
                    disabled={terms.length === 0}
                    options={terms.map((t) => ({ value: t.id, label: t.name }))}
                  />
                </Col>
                <Col xs={24} sm={12} lg={6}>
                  <div style={{ fontSize: 11, color: SP.muted, fontWeight: 700, marginBottom: 4 }}>
                    {" " + uiText("ПОИСК") + " "}</div>
                  <Input
                    prefix={<SearchOutlined />}
                    placeholder={uiText("Имя ученика")}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    allowClear
                    disabled={!ready}
                  />
                </Col>
                {classWithoutSubjects && (
                  <Col xs={24}>
                    <Alert
                      type="info"
                      showIcon
                      message={
                        isTeacher
                          ? uiText("В этом классе нет ваших предметов. Если предмет должен быть здесь, попросите директора добавить урок в расписание класса.")
                          : uiText("У этого класса пока нет предметов. Добавьте уроки в расписание класса — предметы появятся здесь.")
                      }
                    />
                  </Col>
                )}
                <Col xs={24} lg={12} style={finals ? { display: 'none' } : undefined}>
                  <div style={{ fontSize: 11, color: SP.muted, fontWeight: 700, marginBottom: 4 }}>
                    {" " + uiText("ДАТЫ УРОКОВ") + " "}</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <DatePicker.RangePicker
                      style={{ flex: 1, minWidth: 0 }}
                      format="DD.MM.YYYY"
                      allowClear={false}
                      placeholder={[uiText("С даты"), uiText("По дату")]}
                      disabled={!ready}
                      value={[dayjs(visibleRange.start), dayjs(visibleRange.end)]}
                      disabledDate={(d) =>
                        d.isBefore(dayjs(bounds.start), 'day') ||
                        d.isAfter(dayjs(bounds.end), 'day')
                      }
                      onChange={(v) => {
                        const [from, to] = v ?? []
                        setStoredRange(
                          from && to
                            ? storeRange(
                                { start: from.format('YYYY-MM-DD'), end: to.format('YYYY-MM-DD') },
                                bounds,
                              )
                            : null,
                        )
                      }}
                    />
                    <Button onClick={() => setStoredRange(null)} disabled={!ready || !narrowed}>
                      {uiText("Сбросить")}
                    </Button>
                  </div>
                </Col>
              </Row>
            </Card>
          </motion.div>

          {/* Журнал */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: 0.05 }}
          >
            <Card className="glass" bordered={false} styles={{ body: { padding: 12 } }}>
              {!ready ? (
                <SproutEmpty
                  icon={<GraduationCap size={32} strokeWidth={1.8} />}
                  title={uiText("Выберите класс и предмет")}
                  description={
                    !activeGroupId && !activeSubjectId
                      ? uiText("Сверху выберите класс и предмет — журнал откроется автоматически")
                      : !activeGroupId
                        ? uiText("Осталось выбрать класс")
                        : uiText("Осталось выбрать предмет")
                  }
                  minHeight={220}
                />
              ) : finals ? (
                <FinalGradesTable
                  groupId={activeGroupId!}
                  subjectId={activeSubjectId!}
                  students={visibleChildren}
                  canGrade={canGrade}
                  onDirtyChange={setFinalsDirty}
                  onSaved={() => {
                    // Итог виден и в журнале; недостающая четверть могла появиться
                    loadTermGrades()
                    termsApi.list().then(setTerms).catch(() => {})
                  }}
                />
              ) : (
                <>
                  {/* Тулбар: предмет · четверть · счётчики · «+ урок» */}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      marginBottom: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Space size={8} wrap>
                      {activeSubject && (
                        <Tag
                          style={{
                            background: activeSubject.color + '22',
                            color: activeSubject.color,
                            border: 'none',
                            fontWeight: 700,
                            borderRadius: 8,
                          }}
                        >
                          {activeSubject.name}
                        </Tag>
                      )}
                      {activeTerm && (
                        <Tag color="green" style={{ borderRadius: 8, fontWeight: 700, margin: 0 }}>
                          {activeTerm.name}
                        </Tag>
                      )}
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {visibleChildren.length} {" " + uiText("уч. ·") + " "}
                        {gradesReady ? (
                          <>{dateColumns.length} {" " + uiText("уроков") + " "}</>
                        ) : (
                          <span className="gj-sk gj-sk--text" aria-hidden="true" />
                        )}
                      </Text>
                    </Space>
                    <DatePicker
                      size="small"
                      placeholder={uiText("+ урок (дата)")}
                      format="DD.MM.YYYY"
                      value={null}
                      suffixIcon={<PlusOutlined />}
                      onChange={(d: dayjs.Dayjs | null) =>
                        d && addLessonDate(d.format('YYYY-MM-DD'))
                      }
                    />
                  </div>

                  {narrowed && (
                    <Text
                      type="secondary"
                      style={{ display: 'block', fontSize: 12, marginBottom: 10 }}
                    >
                      {uiText("Показаны уроки только за выбранные даты. Средний балл и оценка за четверть считаются по всей четверти.")}
                    </Text>
                  )}

                  {activeTerm && (
                    <div className="gj-term-legend">
                      <b>{uiText("Чет.")}</b>
                      <span>
                        <span className="gj-term-mark is-teacher">5</span>
                        {uiText("поставил учитель")}
                      </span>
                      <span>
                        <span className="gj-term-mark is-system">5</span>
                        {uiText("расчётная по среднему баллу")}
                      </span>
                      {canGrade && (
                        <span>{uiText("Нажмите на итог, чтобы поставить его самому.")}</span>
                      )}
                    </div>
                  )}

                  {canMarkAbsent && (
                    <Text
                      type="secondary"
                      style={{ display: 'block', fontSize: 12, marginBottom: 10 }}
                    >
                      {uiText("Чтобы отметить «не был», нажмите на клетку ученика. Чтобы убрать отметку, нажмите на «н».")}
                    </Text>
                  )}

                  {visibleChildren.length === 0 ? (
                    <Empty
                      description={uiText("Учеников не найдено")}
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                    />
                  ) : !gradesReady ? (
                    <JournalSkeleton names={visibleChildren.map((c) => `${c.firstName} ${c.lastName}`.trim())} />
                  ) : (
                    <div className="gj-wrap" ref={journalRef}>
                      <table className="gj">
                        <thead>
                          <tr>
                            <th rowSpan={2} className="gj-th gj-sticky gj-col-idx">
                              №
                            </th>
                            <th rowSpan={2} className="gj-th gj-sticky gj-col-name">
                              {" " + uiText("Ученик") + " "}</th>
                            <th
                              rowSpan={2}
                              className="gj-th gj-sticky gj-col-avg"
                              title={uiText("Средний балл за четверть")}
                            >
                              {" " + uiText("Сред.") + " "}</th>
                            <th
                              rowSpan={2}
                              className="gj-th gj-sticky gj-col-term"
                              title={
                                activeTerm
                                  ? uiText("Итог за четверть: оценка учителя, а без неё расчётная")
                                  : uiText("Оценка за четверть (округлённый средний балл)")
                              }
                            >
                              {" " + uiText("Чет.") + " "}</th>
                            {monthGroups.length > 0 ? (
                              monthGroups.map((mg) => (
                                <th
                                  key={mg.key}
                                  className="gj-th gj-month"
                                  colSpan={mg.dates.length}
                                >
                                  {mg.label}
                                </th>
                              ))
                            ) : (
                              <th
                                rowSpan={2}
                                className="gj-th"
                                style={{ minWidth: 240, fontWeight: 500, textTransform: 'none' }}
                              >
                                {" " + uiText("Уроков нет — добавьте дату справа сверху или кликните «+»") + " "}</th>
                            )}
                          </tr>
                          <tr>
                            {dateColumns.map((d) => {
                              const dj = dayjs(d)
                              return (
                                <th
                                  key={d}
                                  className="gj-th gj-th--day gj-date"
                                  title={`${dj.date()} ${MONTHS_RU[dj.month()].toLowerCase()} ${dj.year()}`}
                                >
                                  <span className="gj-date-d">{dj.format('DD')}</span>
                                  <span className="gj-date-w">{WD_SHORT[dj.day()]}</span>
                                </th>
                              )
                            })}
                          </tr>
                        </thead>
                        <tbody>
                          {visibleChildren.map((c, i) => {
                            const fullName = `${c.firstName} ${c.lastName}`.trim()
                            const avg = avgByStudent[c.id] ?? 0
                            const termGrade = avg > 0 ? Math.round(avg) : null
                            const byDate = gradesByStudentDate[c.id] ?? {}
                            const cols =
                              dateColumns.length > 0 ? dateColumns : ['__none__']
                            return (
                              <tr key={c.id}>
                                <td className="gj-sticky gj-col-idx">{i + 1}</td>
                                <td className="gj-sticky gj-col-name">
                                  <div
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 9,
                                    }}
                                  >
                                    <Avatar
                                      size={28}
                                      style={{
                                        background: SP.primaryGhost,
                                        color: SP.primaryDeep,
                                        fontWeight: 700,
                                        fontSize: 12,
                                        flexShrink: 0,
                                      }}
                                    >
                                      {c.firstName[0]}
                                      {c.lastName[0]}
                                    </Avatar>
                                    <div style={{ minWidth: 0 }}>
                                      <div
                                        style={{
                                          fontWeight: 600,
                                          color: SP.text,
                                          fontSize: 13,
                                          whiteSpace: 'nowrap',
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                        }}
                                      >
                                        {fullName}
                                      </div>
                                      <div style={{ fontSize: 11, color: SP.muted }}>
                                        {groups.find((g) => g.id === c.groupId)?.name ?? '—'}
                                      </div>
                                    </div>
                                  </div>
                                </td>
                                <td
                                  className="gj-sticky gj-col-avg"
                                  style={{ color: avg > 0 ? gradeColor(avg) : SP.muted }}
                                >
                                  {avg > 0 ? avg.toFixed(1) : '—'}
                                </td>
                                <td
                                  className="gj-sticky gj-col-term"
                                  style={{
                                    color: termGrade ? gradeColor(termGrade) : SP.muted,
                                  }}
                                >
                                  {/* Четвертей в школе нет — показываем только округлённый средний за месяц */}
                                  {activeTerm ? (
                                    termPending ? (
                                      <span className="gj-sk gj-sk--avg" aria-hidden="true" />
                                    ) : (
                                      renderTermMark(c.id, fullName)
                                    )
                                  ) : (
                                    (termGrade ?? '—')
                                  )}
                                </td>

                                {cols.map((d) => {
                                  if (d === '__none__') {
                                    return (
                                      <td
                                        key={d}
                                        className="gj-cell"
                                        style={canGrade ? undefined : { cursor: 'default' }}
                                        onClick={() => openAdd(c.id, fullName)}
                                      >
                                        {canGrade && <span className="gj-add">+</span>}
                                      </td>
                                    )
                                  }
                                  const cell = byDate[d] ?? []
                                  const absent =
                                    cell.length === 0 ? absentStatusOf(c.id, d) : null
                                  const mark = absent
                                    ? ABSENT_MARK[absent] ?? ABSENT_MARK.ABSENT
                                    : null
                                  return (
                                    <td
                                      key={d}
                                      className="gj-cell"
                                      data-date={d}
                                      style={
                                        mark
                                          ? { cursor: canMarkAbsent ? 'pointer' : 'not-allowed' }
                                          : canGrade ? undefined : { cursor: 'default' }
                                      }
                                      onClick={() => {
                                        if (mark) {
                                          if (canMarkAbsent) {
                                            setAbsentTarget({ studentId: c.id, studentName: fullName, date: d, status: absent! })
                                          }
                                          return
                                        }
                                        if (cell.length > 0) {
                                          if (canGrade) message.info(alreadyGraded)
                                          return
                                        }
                                        openAdd(c.id, fullName, d)
                                      }}
                                    >
                                      {cell.length > 0 ? (
                                        <div className="gj-cell-grades">
                                          {cell.map((g) => (
                                            <span
                                              key={g.id}
                                              onClick={(e) => e.stopPropagation()}
                                            >
                                              <Popconfirm
                                                disabled={!canGrade}
                                                title={uiText("Удалить оценку {0}?", formatGrade(g.value))}
                                                description={
                                                  <div style={{ fontSize: 12 }}>
                                                    <div>
                                                      {gradeLabel(g)} ·{' '}
                                                      {dayjs(g.date).format('D MMM')}
                                                    </div>
                                                    {g.comment && <div>«{g.comment}»</div>}
                                                  </div>
                                                }
                                                okText={uiText("Удалить")}
                                                cancelText={uiText("Отмена")}
                                                okButtonProps={{ danger: true }}
                                                onConfirm={() => removeGrade(g)}
                                              >
                                                <span
                                                  className="gj-grade"
                                                  style={{ background: gradeColor(g.value) }}
                                                  title={`${gradeLabel(g)} · ${dayjs(g.date).format('D MMM')}${g.comment ? ' · ' + g.comment : ''}`}
                                                >
                                                  {formatGrade(g.value)}
                                                </span>
                                              </Popconfirm>
                                            </span>
                                          ))}
                                        </div>
                                      ) : mark ? (
                                        <span
                                          className="gj-absent"
                                          style={{ color: mark.color }}
                                          title={
                                            canMarkAbsent
                                              ? uiText("{0} — нажмите, чтобы убрать отметку", mark.label)
                                              : uiText("{0} — оценку поставить нельзя", mark.label)
                                          }
                                        >
                                          {mark.ch}
                                        </span>
                                      ) : canGrade ? (
                                        <span className="gj-add">+</span>
                                      ) : null}
                                    </td>
                                  )
                                })}
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {loading && gradesReady && (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {" " + uiText("Загружаю...") + " "}</Text>
                  )}
                </>
              )}
            </Card>
          </motion.div>
        </>
      )}

      <TermGradeModal
        target={
          termTarget && termData && activeTerm && activeSubject
            ? {
                ...termTarget,
                termId: activeTerm.id,
                subjectId: activeSubject.id,
                termName: activeTerm.name,
                subjectName: activeSubject.name,
              }
            : null
        }
        item={termTarget ? (termData?.byStudent[termTarget.studentId] ?? null) : null}
        scaleMax={termData?.scaleMax ?? 5}
        onClose={() => setTermTarget(null)}
        onSaved={applyTermGrade}
      />

      {/* Modal */}
      <Modal
        title={
          <Space>
            <GraduationCap size={18} />
            <span>
              {" " + uiText("Оценка —") + " "}{editing?.studentName} ·{' '}
              <span style={{ color: activeSubject?.color, fontWeight: 700 }}>
                {activeSubject?.name}
              </span>
            </span>
          </Space>
        }
        open={!!editing}
        onCancel={() => setEditing(null)}
        onOk={submit}
        okText={uiText("Поставить")}
        cancelText={uiText("Отмена")}
        confirmLoading={saving}
        okButtonProps={{ disabled: modalGraded }}
        destroyOnClose
        footer={(_, { OkBtn, CancelBtn }) => (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
            {canMarkAbsent && (
              // Своя строка: вчетвером кнопки в окно не помещаются
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, width: '100%' }}>
                <Button
                  danger
                  onClick={() => markAbsentFromModal('lesson')}
                  loading={marking}
                  disabled={!!absentBlockReason}
                >
                  {uiText("Не был на уроке")}
                </Button>
                <Button
                  danger
                  type="text"
                  onClick={() => markAbsentFromModal('day')}
                  loading={marking}
                  disabled={!!absentBlockReason}
                >
                  {uiText("Не был весь день")}
                </Button>
              </div>
            )}
            <CancelBtn />
            <OkBtn />
          </div>
        )}
      >
        {modalGraded && <Alert type="warning" showIcon message={alreadyGraded} style={{ marginBottom: 12 }} />}
        <Form layout="vertical" form={form}>
          <Row gutter={12}>
            {essay ? (
              (['part1', 'part2'] as const).map((name, i) => (
                <Col span={6} key={name}>
                  <Form.Item
                    name={name}
                    label={uiText("Оценка {0}", i + 1)}
                    rules={[{ required: true, message: uiText("Введите оценку") }]}
                  >
                    <InputNumber min={1} max={10} precision={0} style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
              ))
            ) : (
              <Col span={12}>
                <Form.Item
                  name="value"
                  label={uiText("Оценка")}
                  rules={[{ required: true, message: uiText("Введите оценку") }]}
                >
                  <InputNumber min={1} max={10} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            )}
            <Col span={12}>
              <Form.Item name="type" label={uiText("Тип")} rules={[{ required: true }]}>
                <Select
                  options={[
                    ...Object.entries(TYPE_LABELS).map(([v, l]) => ({ value: v, label: l })),
                    { value: ESSAY, label: uiText("Изложение") },
                  ]}
                />
              </Form.Item>
            </Col>
          </Row>
          {essay && (
            <div role="status" style={{ marginTop: -8, marginBottom: 16 }}>
              {part1 && part2 ? (
                <b style={{ fontSize: 16 }}>{essayFormula(part1, part2)}</b>
              ) : (
                <Text type="secondary">{uiText("Итог — среднее двух оценок, без округления.")}</Text>
              )}
            </div>
          )}
          <Form.Item name="date" label={uiText("Дата")} rules={[{ required: true }]}>
            <DatePicker style={{ width: '100%' }} format="DD.MM.YYYY" />
          </Form.Item>
          <Form.Item name="comment" label={uiText("Комментарий (необязательно)")}>
            <Input.TextArea rows={2} placeholder={uiText("За что")} />
          </Form.Item>
        </Form>
        {canMarkAbsent && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {absentBlockReason ??
              (modalDate?.isSame(dayjs(), 'day')
                ? uiText("«На уроке» — только по этому предмету, «весь день» — по всем. Это сегодня, поэтому родитель получит уведомление.")
                : uiText("«На уроке» — только по этому предмету, «весь день» — по всем. Родитель увидит отметку."))}
          </Text>
        )}
      </Modal>

      <Modal
        title={
          absentTarget
            ? `${absentTarget.studentName} · ${dayjs(absentTarget.date).format('DD.MM.YYYY')}`
            : ''
        }
        open={!!absentTarget}
        onCancel={() => setAbsentTarget(null)}
        onOk={clearAbsentMark}
        okText={uiText("Убрать отметку")}
        cancelText={uiText("Отмена")}
        confirmLoading={marking}
        destroyOnClose
      >
        <p style={{ marginTop: 0 }}>
          <b>{absentTarget ? (ABSENT_MARK[absentTarget.status] ?? ABSENT_MARK.ABSENT).label : ''}</b>
        </p>
        <Text type="secondary">
          {absentTarget?.status === 'LESSON'
            ? uiText("Если убрать отметку, ученик будет считаться присутствующим на этом уроке. После этого можно поставить оценку.")
            : uiText("Если убрать отметку, ученик будет считаться присутствующим весь этот день. После этого можно поставить оценку.")}
        </Text>
      </Modal>
    </div>
  )
}
