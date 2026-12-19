import { uiLanguage, uiText } from '../i18n/uiText'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Avatar,
  Button,
  Card,
  Col,
  DatePicker,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  Segmented,
  App as AntdApp,
} from 'antd'
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  MedicineBoxOutlined,
  CalendarOutlined,
} from '@ant-design/icons'
import { motion } from 'framer-motion'
import dayjs, { Dayjs } from 'dayjs'

import { ClipboardCheck } from 'lucide-react'
import { SproutCard, SproutEmpty, SproutPageHeader } from '../components/sprout'
import ClassFilter, {
  EMPTY_SELECTION,
  defaultSelection,
  type ClassSelection,
} from '../components/ClassFilter'
import StatCard from '../components/ui/StatCard'
import { useDataStore } from '../store/dataStore'
import TeacherNoAccess, { useTeacherWithoutClasses } from '../components/TeacherNoAccess'
import { useAuthStore } from '../store/authStore'
import { useLabels } from '../hooks/useLabels'
import { cap } from '../lib/labels'
import { isSchoolDirector } from '../lib/roles'
import { http } from '../api'
import type { AttendanceStatus } from '../types'

const { Text } = Typography

type StatusApi = 'PRESENT' | 'ABSENT' | 'SICK' | 'VACATION'

const STATUS_LABEL: Record<
  AttendanceStatus,
  { label: string; color: string; icon: React.ReactNode }
> = {
  present: {
    get label() { return uiText("Присутствует") },
    color: 'green',
    icon: <CheckCircleOutlined />,
  },
  absent: {
    get label() { return uiText("Отсутствует") },
    color: 'red',
    icon: <CloseCircleOutlined />,
  },
  sick: {
    get label() { return uiText("Болеет") },
    color: 'orange',
    icon: <MedicineBoxOutlined />,
  },
  vacation: {
    get label() { return uiText("Отпуск") },
    color: 'blue',
    icon: <CalendarOutlined />,
  },
}

function toApi(s: AttendanceStatus): StatusApi {
  return s.toUpperCase() as StatusApi
}
function fromApi(s: StatusApi): AttendanceStatus {
  return s.toLowerCase() as AttendanceStatus
}

/** Статус только для чтения; null — на эту дату отметки нет. */
function StatusTag({ status }: { status: AttendanceStatus | null }) {
  if (!status) return <Tag>{uiText("Не отмечено")}</Tag>
  const { color, icon, label } = STATUS_LABEL[status]
  return (
    <Tag color={color} icon={icon}>
      {label}
    </Tag>
  )
}

interface AttendanceApi {
  id: string
  studentId: string
  groupId: string
  date: string
  status: StatusApi
  note: string | null
}

export default function AttendancePage() {
  const { message } = AntdApp.useApp()
  const groups = useDataStore((s) => s.groups)
  const childrenAll = useDataStore((s) => s.children)
  const noClasses = useTeacherWithoutClasses()
  const user = useAuthStore((s) => s.user)
  const L = useLabels()
  const isSchool = L.isSchool

  const [date, setDate] = useState<Dayjs>(dayjs())
  // Посещаемость отмечают по одному классу: пока класс не выбран, список пуст.
  const [sel, setSel] = useState<ClassSelection>(EMPTY_SELECTION)
  const selTouched = useRef(false)
  const groupFilter = sel.groupId ?? undefined
  const isTeacher = user?.role === 'TEACHER' || user?.role === 'teacher'
  // Директор школы посещаемость только смотрит: без переключателей и массовой отметки.
  const readOnly = isSchoolDirector(user)

  // Класс по умолчанию: у учителя — его класс, если класс в школе один — он.
  useEffect(() => {
    if (selTouched.current || groups.length === 0) return
    const d = defaultSelection(groups, isTeacher ? user?.groupId : null)
    if (d.groupId) setSel(d)
  }, [groups, isTeacher, user?.groupId])

  const [records, setRecords] = useState<AttendanceApi[]>([])
  const [loading, setLoading] = useState(false)

  const dateStr = date.format('YYYY-MM-DD')

  const loadAttendance = async () => {
    if (!user) return
    if (!groupFilter) {
      setRecords([])
      return
    }
    try {
      setLoading(true)
      const res = await http.get<AttendanceApi[]>('/v1/attendance', {
        params: {
          date: dateStr,
          groupId: groupFilter,
        },
      })
      setRecords(res.data || [])
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        uiText("Не удалось загрузить посещаемость")
      message.error(msg)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadAttendance()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateStr, groupFilter])

  const children = useMemo(() => {
    if (!groupFilter) return []
    return childrenAll.filter((c) => c.groupId === groupFilter)
  }, [childrenAll, groupFilter, uiLanguage()])

  const rows = useMemo(() => {
    return children.map((c) => {
      const rec = records.find((a) => a.studentId === c.id)
      return {
        key: c.id,
        child: c,
        record: rec,
        // Тому, кто отмечает, без отметки предлагаем «Присутствует»; при просмотре
        // несделанную отметку за присутствие не выдаём.
        status: rec ? fromApi(rec.status) : readOnly ? null : ('present' as AttendanceStatus),
        group: groups.find((g) => g.id === c.groupId),
      }
    })
  }, [children, records, groups, readOnly, uiLanguage()])

  const stats = useMemo(() => {
    const acc: Record<AttendanceStatus, number> = {
      present: 0,
      absent: 0,
      sick: 0,
      vacation: 0,
    }
    rows.forEach((r) => {
      if (r.status) acc[r.status]++
    })
    return acc
  }, [rows, uiLanguage()])

  const unmarked = rows.filter((r) => !r.status).length

  const setStatus = async (
    studentId: string,
    status: AttendanceStatus,
  ) => {
    try {
      await http.post('/v1/attendance/mark', {
        studentId,
        date: dateStr,
        status: toApi(status),
      })
      await loadAttendance()
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        uiText("Не удалось отметить")
      message.error(msg)
    }
  }

  const markAllPresent = async () => {
    try {
      await Promise.all(
        rows.map((r) =>
          http.post('/v1/attendance/mark', {
            studentId: r.child.id,
            date: dateStr,
            status: 'PRESENT',
          }),
        ),
      )
      await loadAttendance()
      message.success(uiText("Все отмечены как присутствующие"))
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        uiText("Ошибка массовой отметки")
      message.error(msg)
    }
  }

  return (
    <div>
      <SproutPageHeader
        title={uiText("Посещаемость")}
        icon={<ClipboardCheck size={22} strokeWidth={2} />}
        iconAccent="lilac"
        description={
          readOnly
            ? uiText("Посещаемость на {0}", date.format('DD.MM.YYYY'))
            : uiText("Отметка посещаемости на {0}", date.format('DD.MM.YYYY'))
        }
        actions={
          <Space>
            <DatePicker
              value={date}
              onChange={(d) => d && setDate(d)}
              allowClear={false}
              format="DD.MM.YYYY"
            />
            {!readOnly && (
              <Button type="primary" onClick={markAllPresent} disabled={!groupFilter || rows.length === 0}>
                {" " + uiText("Все присутствуют") + " "}</Button>
            )}
          </Space>
        }
      />

      {readOnly && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={uiText("Посещаемость открыта только для просмотра")}
          description={uiText("Посещаемость отмечает учитель.")}
        />
      )}

      {groupFilter && (
      <Row gutter={[16, 16]}>
        <Col xs={12} md={6}>
          <StatCard
            title={uiText("Присутствуют")}
            value={stats.present}
            variant="success"
          />
        </Col>
        <Col xs={12} md={6}>
          <StatCard title={uiText("Отсутствуют")} value={stats.absent} variant="danger" />
        </Col>
        <Col xs={12} md={6}>
          <StatCard title={uiText("Болеют")} value={stats.sick} variant="warning" />
        </Col>
        <Col xs={12} md={6}>
          <StatCard
            title={uiText("В отпуске")}
            value={stats.vacation}
            variant="primary"
          />
        </Col>
      </Row>
      )}

      {groupFilter && unmarked > 0 && (
        <Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
          {uiText("Не отмечено: {0}", unmarked)}
        </Text>
      )}

      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="mt-4"
      >
        {noClasses ? (
          <TeacherNoAccess missing="classes" />
        ) : (
        <Card className="glass" bordered={false}>
          <div className="mb-3">
            <ClassFilter
              groups={groups}
              value={sel}
              onChange={(n) => {
                selTouched.current = true
                setSel(n)
              }}
            />
          </div>
          {!groupFilter ? (
            <SproutEmpty
              icon={<ClipboardCheck size={28} strokeWidth={1.8} />}
              title={uiText("Выберите класс")}
              description={uiText("Сначала параллель, затем букву класса. Список учеников появится после выбора.")}
              minHeight={200}
            />
          ) : (
          <Table
            rowKey="key"
            loading={loading}
            dataSource={rows}
            pagination={{ pageSize: 12 }}
            scroll={{ x: 700 }}
            columns={[
              {
                title: cap(L.student),
                key: 'child',
                render: (_, r) => (
                  <Space>
                    <Avatar
                      size={32}
                      style={{ background: r.group?.color || '#3B8FBF' }}
                    >
                      {r.child.firstName[0]}
                    </Avatar>
                    <div>
                      <div style={{ fontWeight: 600 }}>
                        {r.child.lastName} {r.child.firstName}
                      </div>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {r.group?.name || '—'}
                      </Text>
                    </div>
                  </Space>
                ),
              },
              ...(readOnly
                ? [
                    {
                      title: uiText("Статус"),
                      key: 'status',
                      render: (_: unknown, r: (typeof rows)[number]) => <StatusTag status={r.status} />,
                    },
                  ]
                : [
                    {
                      title: uiText("Статус"),
                      key: 'status',
                      render: (_: unknown, r: (typeof rows)[number]) => (
                        <Segmented
                          size="small"
                          value={r.status ?? undefined}
                          onChange={(v) =>
                            setStatus(r.child.id, v as AttendanceStatus)
                          }
                          options={[
                            {
                              value: 'present',
                              label: STATUS_LABEL.present.label,
                              icon: STATUS_LABEL.present.icon,
                            },
                            {
                              value: 'absent',
                              label: STATUS_LABEL.absent.label,
                              icon: STATUS_LABEL.absent.icon,
                            },
                            {
                              value: 'sick',
                              label: STATUS_LABEL.sick.label,
                              icon: STATUS_LABEL.sick.icon,
                            },
                            {
                              value: 'vacation',
                              label: STATUS_LABEL.vacation.label,
                              icon: STATUS_LABEL.vacation.icon,
                            },
                          ]}
                        />
                      ),
                    },
                    {
                      title: uiText("Текущий"),
                      key: 'current',
                      render: (_: unknown, r: (typeof rows)[number]) => <StatusTag status={r.status} />,
                    },
                  ]),
            ]}
          />
          )}
        </Card>
        )}
      </motion.div>
    </div>
  )
}
