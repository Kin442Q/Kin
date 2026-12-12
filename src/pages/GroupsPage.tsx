import { uiLanguage, uiText } from '../i18n/uiText'
import { useEffect, useMemo, useState } from 'react'
import {
  Button,
  Col,
  Collapse,
  Form,
  Grid,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Row,
  Space,
  Table,
  Tag,
  Avatar,
  Select,
  DatePicker,
  App as AntdApp,
  Tooltip,
} from 'antd'
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  EyeOutlined,
  CalendarOutlined,
} from '@ant-design/icons'
import { LayoutGrid, TrendingUp, Wallet } from 'lucide-react'
import { Column, Pie } from '@ant-design/charts'
import { motion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import dayjs from 'dayjs'

import {
  SP,
  SproutPageHeader,
  SproutCard,
  SproutKPI,
  SproutEmpty,
} from '../components/sprout'
import { useDataStore } from '../store/dataStore'
import { refreshTenantData } from '../hooks/useTenantSync'
import { useLabels } from '../hooks/useLabels'
import { useFeature } from '../hooks/useFeature'
import { useAttendanceSummary, sumAttendance } from '../hooks/useAttendanceSummary'
import { useAuthStore } from '../store/authStore'
import { cap } from '../lib/labels'
import { http } from '../api'
import type { Group, GroupFinance } from '../types'
import { calcGroupFinances } from '../lib/finance'
import { formatMoney, formatMoneyCompact, formatPercent } from '../lib/format'
import { useChartTheme } from '../theme/chartTheme'
import { classLetterOf, groupByGrade, plural, type GradeGroup } from '../lib/classes'
import SchoolYearTransitionModal from '../components/SchoolYearTransitionModal'

// Sprout-палитра для группы
const GROUP_COLORS = [
  '#0D7A7C', // mint
  '#3B8FBF', // blue
  '#FFB020', // yellow
  '#8B7BD4', // lilac
  '#FF8A65', // rose
  '#D9709B', // pink
  '#1BA6A0', // cyan
  '#075B5D', // mint deep
]

const { useBreakpoint } = Grid

export default function GroupsPage() {
  const chartTheme = useChartTheme()
  const navigate = useNavigate()
  const { message } = AntdApp.useApp()
  const screens = useBreakpoint()
  const isMobile = !screens.md
  const L = useLabels()
  // Финансовые части страницы зависят от разделов, включённых для учреждения.
  const showFinance = useFeature('analytics')
  const showPayments = useFeature('payments')
  const showExpenses = useFeature('expenses')
  const showHomeroom = useFeature('homeroom')
  // Учителя школы — кандидаты в классные руководители
  const [teachers, setTeachers] = useState<Array<{ id: string; fullName: string }>>([])
  const isSchool = L.isSchool

  const groups = useDataStore((s) => s.groups)
  const children = useDataStore((s) => s.children)
  const payments = useDataStore((s) => s.payments)
  const expenses = useDataStore((s) => s.expenses)
  const extraIncome = useDataStore((s) => s.extraIncome)
  const attendance = useDataStore((s) => s.attendance)
  const staff = useDataStore((s) => s.staff)

  const [month, setMonth] = useState<string>(dayjs().format('YYYY-MM'))
  // Посещаемость за выбранный месяц — с сервера (в локальном хранилище отметок нет).
  const showAttendance = useFeature('attendance')
  const user = useAuthStore((s) => s.user)
  const attendanceMonth = useAttendanceSummary(
    {
      from: `${month}-01`,
      to: dayjs(`${month}-01`).endOf('month').format('YYYY-MM-DD'),
    },
    showAttendance && !!user?.kindergartenId,
  )
  const [modalOpen, setModalOpen] = useState(false)
  // Перевод школы на новый учебный год — только администратору школы
  const [yearOpen, setYearOpen] = useState(false)
  const canNewYear = (user?.role === 'admin' || user?.role === 'SUPER_ADMIN') && !!user?.kindergartenId
  const [editing, setEditing] = useState<Group | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [form] = Form.useForm()

  const finances = useMemo<GroupFinance[]>(
    () =>
      calcGroupFinances({
        groups,
        children,
        payments,
        expenses,
        extraIncome,
        attendance,
        month,
      }),
    [groups, children, payments, expenses, extraIncome, attendance, month, uiLanguage()],
  )

  const total = useMemo(() => {
    const income = finances.reduce((s, g) => s + g.income, 0)
    const exp = finances.reduce((s, g) => s + g.expenses, 0)
    const profit = income - exp
    // «Выгодная» — только если есть реальный доход и прибыль не отрицательная.
    // Группа без доходов (profit === 0) не считается выгодной — данных нет.
    const withData = finances.filter((g) => g.income > 0 || g.expenses > 0)
    const profitable = withData.filter((g) => g.profit >= 0).length
    return {
      income,
      exp,
      profit,
      profitable,
      count: finances.length,
      withDataCount: withData.length,
    }
  }, [finances, uiLanguage()])

  const incomeShare = finances
    .filter((g) => g.income > 0)
    .map((g) => ({ type: g.group.name, value: g.income }))

  useEffect(() => {
    if (!showHomeroom) return
    http
      .get<Array<{ id: string; fullName: string; isActive: boolean }>>('/v1/teachers')
      .then((r) => setTeachers(r.data.filter((t) => t.isActive)))
      .catch(() => setTeachers([]))
  }, [showHomeroom])

  const openCreate = () => {
    setEditing(null)
    form.resetFields()
    form.setFieldsValue({
      color: GROUP_COLORS[groups.length % GROUP_COLORS.length],
      monthlyFee: 1200,
      fixedMonthlyExpense: 6000,
    })
    setModalOpen(true)
  }

  const openEdit = (g: Group) => {
    setEditing(g)
    form.setFieldsValue({ ...g, homeroomTeacherId: g.homeroomTeacher?.id })
    setModalOpen(true)
  }

  const submit = async () => {
    try {
      const values = await form.validateFields()
      setSubmitting(true)

      // Поля скрытых разделов не отправляем: иначе при редактировании
      // существующая плата/расходы группы затёрлись бы нулём.
      const body = {
        name: values.name,
        ageRange: values.ageRange,
        ...(showPayments ? { monthlyFee: Number(values.monthlyFee || 0) } : {}),
        ...(showExpenses
          ? { fixedMonthlyExpense: Number(values.fixedMonthlyExpense || 0) }
          : {}),
        color: values.color || GROUP_COLORS[0],
        // null снимает руководителя; поле не отправляем, если раздел выключен
        ...(showHomeroom ? { homeroomTeacherId: values.homeroomTeacherId ?? null } : {}),
      }

      if (editing) {
        await http.patch(`/v1/groups/${editing.id}`, body)
        message.success(uiText("{0} обновлён{1}", cap(L.group), !L.isSchool ? 'а' : ''))
      } else {
        await http.post('/v1/groups', body)
        message.success(uiText("{0} созда{1}", cap(L.group), !L.isSchool ? 'на' : uiText("н")))
      }

      setModalOpen(false)
      refreshTenantData()
    } catch (err: any) {
      if (err?.errorFields) return
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        uiText("Не удалось сохранить {0}", L.group)
      message.error(msg)
    } finally {
      setSubmitting(false)
    }
  }

  const remove = async (g: Group) => {
    try {
      await http.delete(`/v1/groups/${g.id}`)
      message.success(uiText("«{0}» удалён{1}", g.name, !L.isSchool ? 'а' : ''))
      refreshTenantData()
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        uiText("Не удалось удалить {0}", L.group)
      message.error(msg)
    }
  }

  const columns = [
    {
      title: cap(L.group),
      key: 'name',
      render: (_: unknown, row: GroupFinance) => (
        <Space>
          <Avatar
            style={{
              background: row.group.color,
              color: 'white',
              fontWeight: 700,
            }}
          >
            {classLetterOf(row.group.name).slice(0, 2)}
          </Avatar>
          <div>
            <div style={{ fontWeight: 600, color: SP.text }}>{row.group.name}</div>
            <span style={{ color: SP.muted, fontSize: 12 }}>
              {[
                row.group.ageRange,
                showHomeroom && row.group.homeroomTeacher
                  ? uiText("Классный руководитель: {0}", row.group.homeroomTeacher.fullName)
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        </Space>
      ),
      fixed: 'left' as const,
    },
    {
      title: uiText("Учеников"),
      dataIndex: 'childrenCount',
      key: 'childrenCount',
      sorter: (a: GroupFinance, b: GroupFinance) => a.childrenCount - b.childrenCount,
      render: (v: number) => (
        <Tag style={{ background: SP.blueSoft, color: SP.blueDeep, border: 'none', fontWeight: 600 }}>
          {v}
        </Tag>
      ),
    },
    {
      title: uiText("Оплатили"),
      dataIndex: 'paidCount',
      key: 'paidCount',
      render: (v: number, row: GroupFinance) => (
        <Tooltip title={uiText("{0} из {1}", v, row.childrenCount)}>
          <Tag style={{ background: SP.primaryGhost, color: SP.primaryDeep, border: 'none', fontWeight: 600 }}>
            {v}
          </Tag>
        </Tooltip>
      ),
    },
    {
      title: uiText("Должники"),
      dataIndex: 'debtorsCount',
      key: 'debtorsCount',
      render: (v: number) =>
        v > 0 ? (
          <Tag style={{ background: 'var(--sp-rose-soft)', color: SP.danger, border: 'none', fontWeight: 600 }}>
            {v}
          </Tag>
        ) : (
          <Tag style={{ background: SP.borderSoft, color: SP.muted, border: 'none' }}>0</Tag>
        ),
    },
    {
      title: uiText("Доход"),
      dataIndex: 'income',
      key: 'income',
      sorter: (a: GroupFinance, b: GroupFinance) => a.income - b.income,
      render: (v: number) => (
        <span className="sp-num" style={{ fontWeight: 600 }}>
          {formatMoneyCompact(v)}
        </span>
      ),
    },
    {
      title: uiText("Расход"),
      dataIndex: 'expenses',
      key: 'expenses',
      sorter: (a: GroupFinance, b: GroupFinance) => a.expenses - b.expenses,
      render: (v: number) => (
        <span className="sp-num" style={{ color: SP.muted }}>
          {formatMoneyCompact(v)}
        </span>
      ),
    },
    {
      title: uiText("Прибыль"),
      dataIndex: 'profit',
      key: 'profit',
      sorter: (a: GroupFinance, b: GroupFinance) => a.profit - b.profit,
      defaultSortOrder: 'descend' as const,
      render: (v: number) => (
        <Tag
          style={{
            background: v >= 0 ? SP.primaryGhost : 'var(--sp-rose-soft)',
            color: v >= 0 ? SP.primaryDeep : SP.danger,
            border: 'none',
            fontWeight: 700,
          }}
        >
          {v >= 0 ? '+' : ''}
          {formatMoneyCompact(v)}
        </Tag>
      ),
    },
    {
      title: uiText("Маржа"),
      dataIndex: 'margin',
      key: 'margin',
      render: (v: number, row: GroupFinance) => (
        <div style={{ minWidth: 110 }}>
          <Progress
            percent={Math.max(0, Math.min(100, v * 100))}
            size="small"
            strokeColor={
              row.profit >= 0
                ? { from: SP.primary, to: `color-mix(in srgb, ${SP.primary} 67%, transparent)` }
                : { from: SP.danger, to: `color-mix(in srgb, ${SP.danger} 67%, transparent)` }
            }
            format={() => (
              <span style={{ fontSize: 11, color: SP.textMid }}>{formatPercent(v)}</span>
            )}
          />
        </div>
      ),
    },
    {
      title: uiText("Посещаемость"),
      dataIndex: 'attendanceRate',
      key: 'attendanceRate',
      render: (_: unknown, row: GroupFinance) => {
        const { pct } = sumAttendance(
          attendanceMonth.days?.filter((d) => d.groupId === row.group.id) ?? null,
        )
        // Без отметок — прочерк, а не 0%.
        if (pct === null) return <span style={{ color: SP.muted }}>—</span>
        return (
          <div style={{ minWidth: 110 }}>
            <Progress
              percent={pct}
              size="small"
              strokeColor={{ from: SP.primary, to: `color-mix(in srgb, ${SP.primary} 67%, transparent)` }}
              format={(p) => <span style={{ fontSize: 11, color: SP.textMid }}>{p}%</span>}
            />
          </div>
        )
      },
    },
    {
      title: '',
      key: 'actions',
      fixed: 'right' as const,
      render: (_: unknown, row: GroupFinance) => (
        <Space>
          <Tooltip title={uiText("Открыть")}>
            <Button
              size="small"
              type="text"
              icon={<EyeOutlined />}
              onClick={() => navigate(`/admin/groups/${row.group.id}`)}
            />
          </Tooltip>
          <Tooltip title={uiText("Редактировать")}>
            <Button
              size="small"
              type="text"
              icon={<EditOutlined />}
              onClick={() => openEdit(row.group)}
            />
          </Tooltip>
          <Popconfirm
            title={uiText("Удалить {0}?", L.group)}
            description={
              uiText("Ученики останутся, но будут без класса")
            }
            okText={uiText("Удалить")}
            cancelText={uiText("Отмена")}
            okButtonProps={{ danger: true }}
            onConfirm={() => remove(row.group)}
          >
            <Button size="small" type="text" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ]

  // Колонки выключенных разделов не показываем.
  const hiddenColumnKeys = new Set<string>([
    ...(showPayments ? [] : ['paidCount', 'debtorsCount']),
    ...(showFinance ? [] : ['income', 'expenses', 'profit', 'margin']),
    ...(showAttendance ? [] : ['attendanceRate']),
  ])
  const visibleColumns = columns.filter((c) => !hiddenColumnKeys.has(c.key as string))

  // Классы по параллелям: 1 класс → А, Б, В; вместо одной длинной таблицы.
  const gradeGroups = useMemo(() => groupByGrade(finances, (r) => r.group.name), [finances, uiLanguage()])
  const [openGrades, setOpenGrades] = useState<string[] | null>(null)
  // Пока пользователь ничего не раскрывал: единственная параллель открыта сразу, остальные свёрнуты.
  const activeGrades =
    openGrades ?? (gradeGroups.length === 1 ? [String(gradeGroups[0].key)] : [])

  const gradeHeader = (gr: GradeGroup<GroupFinance>) => {
    const students = gr.items.reduce((sum, r) => sum + r.childrenCount, 0)
    return (
      <div className="sp-grade-head">
        <span className="sp-grade-badge">{gr.grade ?? '•'}</span>
        <div className="sp-grade-title">
          <b>{gr.label}</b>
          <span className="sp-grade-letters">
            {gr.items.map((r) => (
              <i key={r.group.id} style={{ background: r.group.color }}>
                {classLetterOf(r.group.name).slice(0, 2)}
              </i>
            ))}
          </span>
        </div>
        <span className="sp-grade-meta">
          {gr.items.length} {plural(gr.items.length, [uiText("класс"), uiText("класса"), uiText("классов")])} · {students}{' '}
          {plural(students, [uiText("ученик"), uiText("ученика"), uiText("учеников")])}
        </span>
      </div>
    )
  }

  const renderRows = (rows: GroupFinance[]) =>
    isMobile ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {rows.map((row) => {
                const g = row.group
                const margin = Math.max(0, Math.min(100, row.margin * 100))
                return (
                  <div key={g.id} className="sp-mcard">
                    <div className="sp-mcard-header">
                      <Avatar
                        size={44}
                        style={{
                          background: g.color,
                          color: 'white',
                          fontWeight: 700,
                          fontSize: 16,
                        }}
                      >
                        {classLetterOf(g.name).slice(0, 2)}
                      </Avatar>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="sp-mcard-title">{g.name}</div>
                        <div className="sp-mcard-sub">{g.ageRange}</div>
                      </div>
                      {showFinance && (
                      <Tag
                        style={{
                          background: row.profit >= 0 ? SP.primaryGhost : 'var(--sp-rose-soft)',
                          color: row.profit >= 0 ? SP.primaryDeep : SP.danger,
                          border: 'none',
                          fontWeight: 700,
                          margin: 0,
                        }}
                      >
                        {row.profit >= 0 ? '+' : ''}
                        {formatMoneyCompact(row.profit)}
                      </Tag>
                      )}
                    </div>
  
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: showPayments ? '1fr 1fr 1fr' : '1fr',
                        gap: 8,
                        padding: '6px 0',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 11, color: SP.muted }}>
                          {uiText("Учеников")}
                        </div>
                        <div
                          className="sp-num"
                          style={{ fontWeight: 700, fontSize: 15, color: SP.text }}
                        >
                          {row.childrenCount}
                        </div>
                      </div>
                      {showPayments && (
                        <>
                      <div>
                        <div style={{ fontSize: 11, color: SP.muted }}>{uiText("Оплатили")}</div>
                        <div
                          className="sp-num"
                          style={{
                            fontWeight: 700,
                            fontSize: 15,
                            color: SP.primaryDeep,
                          }}
                        >
                          {row.paidCount}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, color: SP.muted }}>{uiText("Должники")}</div>
                        <div
                          className="sp-num"
                          style={{
                            fontWeight: 700,
                            fontSize: 15,
                            color: row.debtorsCount > 0 ? SP.danger : SP.muted,
                          }}
                        >
                          {row.debtorsCount}
                        </div>
                      </div>
                        </>
                      )}
                    </div>
  
                    {showFinance && (
                      <>
                    <div className="sp-mcard-row">
                      <span className="label">{uiText("Доход")}</span>
                      <span className="value sp-num">{formatMoneyCompact(row.income)}</span>
                    </div>
                    <div className="sp-mcard-row">
                      <span className="label">{uiText("Расход")}</span>
                      <span className="value sp-num" style={{ color: SP.muted }}>
                        {formatMoneyCompact(row.expenses)}
                      </span>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: SP.muted, marginBottom: 4 }}>
                        {" " + uiText("Маржа ·") + " "}{formatPercent(row.margin)}
                      </div>
                      <Progress
                        percent={margin}
                        size="small"
                        strokeColor={row.profit >= 0 ? SP.primary : SP.danger}
                        showInfo={false}
                      />
                    </div>
                      </>
                    )}
  
                    <div className="sp-mcard-actions">
                      <Button
                        size="small"
                        icon={<EyeOutlined />}
                        onClick={() => navigate(`/admin/groups/${g.id}`)}
                      >
                        {" " + uiText("Открыть") + " "}</Button>
                      <Button
                        size="small"
                        icon={<EditOutlined />}
                        onClick={() => openEdit(g)}
                      >
                        {" " + uiText("Изменить") + " "}</Button>
                      <Popconfirm
                        title={uiText("Удалить {0}?", L.group)}
                        okText={uiText("Удалить")}
                        cancelText={uiText("Отмена")}
                        okButtonProps={{ danger: true }}
                        onConfirm={() => remove(g)}
                      >
                        <Button size="small" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    </div>
                  </div>
                )
              })}
            </div>
    ) : (
      <Table
              rowKey={(r) => r.group.id}
              dataSource={rows}
              columns={visibleColumns}
              pagination={false}
              scroll={{ x: showFinance ? 1100 : undefined }}
              size="middle"
              sticky
            />
    )

  return (
    <div>
      <SproutPageHeader
        title={L.groups}
        icon={<LayoutGrid size={22} strokeWidth={2} />}
        iconAccent="yellow"
        description={
          !showFinance
            ? uiText("Классы школы, учителя и состав")
            : uiText("Классы школы и финансовая статистика по каждому")
        }
        actions={
          <Space>
            <DatePicker
              picker="month"
              value={dayjs(month + '-01')}
              onChange={(d) => d && setMonth(d.format('YYYY-MM'))}
              allowClear={false}
            />
            {canNewYear && (
              <Button icon={<CalendarOutlined />} onClick={() => setYearOpen(true)}>
                {uiText("Новый учебный год")}
              </Button>
            )}
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              {uiText("Новый класс")}
            </Button>
          </Space>
        }
      />

      {/* KPI */}
      <Row gutter={[16, 16]}>
        <Col xs={12} md={6}>
          <SproutKPI
            label={uiText("Всего классов")}
            value={String(total.count)}
            accent="mint"
            icon={<LayoutGrid size={18} strokeWidth={2} />}
            delay={0}
          />
        </Col>
        {showFinance && (
          <>
        <Col xs={12} md={6}>
          <SproutKPI
            label={uiText("Доход всех классов")}
            value={formatMoneyCompact(total.income)}
            accent="mint"
            icon={<Wallet size={18} strokeWidth={2} />}
            delay={0.05}
          />
        </Col>
        <Col xs={12} md={6}>
          <SproutKPI
            label={uiText("Расходы всех классов")}
            value={formatMoneyCompact(total.exp)}
            accent="yellow"
            icon={<TrendingUp size={18} strokeWidth={2} />}
            delay={0.1}
          />
        </Col>
        <Col xs={12} md={6}>
          <SproutKPI
            label={uiText("Чистая прибыль")}
            value={`${total.profit >= 0 ? '+' : ''}${formatMoneyCompact(total.profit)}`}
            accent={total.profit >= 0 ? 'mint' : 'rose'}
            hint={
              total.withDataCount > 0
                ? uiText("Выгодных: {0} / {1}", total.profitable, total.withDataCount)
                : uiText("Пока нет данных за месяц")
            }
            icon={<TrendingUp size={18} strokeWidth={2} />}
            delay={0.15}
          />
        </Col>
          </>
        )}
      </Row>

      {/* Charts */}
      {showFinance && (
      <Row gutter={[16, 16]} style={{ marginTop: 16 }} align="stretch">
        <Col xs={24} lg={16} style={{ display: 'flex' }}>
          <SproutCard style={{ width: '100%' }} delay={0.2}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 14,
              }}
            >
              <div style={{ fontSize: 15, fontWeight: 700, color: SP.text }}>
                {" " + uiText("Прибыль по") + " "}{uiText("классам")}
              </div>
              <Tag
                style={{
                  background: SP.lilacSoft,
                  color: SP.lilacDeep,
                  border: 'none',
                  fontWeight: 600,
                }}
              >
                {" " + uiText("выгодность") + " "}</Tag>
            </div>
            {total.withDataCount > 0 ? (
              <Column
                theme={chartTheme}
                data={finances
                  .filter((g) => g.income > 0 || g.expenses > 0)
                  .map((g) => ({
                    group: g.group.name,
                    value: g.profit,
                    type: g.profit >= 0 ? uiText("Прибыль") : uiText("Убыток"),
                  }))}
                xField="group"
                yField="value"
                seriesField="type"
                color={({ type }: { type: string }) =>
                  // Стиль диаграмм из нового дизайна: вертикальный градиент в столбцах
                  type === 'Прибыль'
                    ? 'l(270) 0:#5FD0CB 1:#0D7A7C'
                    : 'l(270) 0:#E89B96 1:#C2453F'
                }
                columnStyle={{ radius: [10, 10, 0, 0] }}
                height={280}
                label={{
                  position: 'top',
                  formatter: (d: { value: number }) => formatMoneyCompact(d.value),
                  style: { fontSize: 11, fill: SP.muted },
                }}
                legend={{ position: 'top-right' }}
              />
            ) : (
              <SproutEmpty
                title={uiText("Пока нет финансовых данных")}
                description={uiText("Прибыль по классам появится после первых оплат и расходов за месяц")}
                minHeight={240}
              />
            )}
          </SproutCard>
        </Col>

        <Col xs={24} lg={8} style={{ display: 'flex' }}>
          <SproutCard style={{ width: '100%' }} delay={0.25}>
            <div style={{ fontSize: 15, fontWeight: 700, color: SP.text, marginBottom: 12 }}>
              {" " + uiText("Доля") + " "}{L.group}{uiText("а в доходе") + " "}</div>
            {incomeShare.length > 0 ? (
              <Pie
                theme={chartTheme}
                data={incomeShare}
                angleField="value"
                colorField="type"
                radius={0.9}
                innerRadius={0.55}
                height={260}
                legend={{ position: 'bottom' }}
                color={GROUP_COLORS}
              />
            ) : (
              <SproutEmpty title={uiText("Нет оплат за месяц")} minHeight={220} />
            )}
          </SproutCard>
        </Col>
      </Row>
      )}

      {/* Table */}
      <SproutCard style={{ marginTop: 16 }} delay={0.3}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 14,
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 700, color: SP.text }}>
            {" " + uiText("Подробно по") + " "}{uiText("классам")}
          </div>
          <Tag style={{ background: SP.surfaceAlt, color: SP.textMid, border: 'none' }}>
            {dayjs(month + '-01').format('MMMM YYYY')}
          </Tag>
        </div>

        {/* Поясняем нули: есть классы, но за месяц нет оплат/расходов */}
        {showFinance && finances.length > 0 && total.withDataCount === 0 && (
          <div
            style={{
              marginBottom: 14,
              padding: '10px 14px',
              borderRadius: 12,
              background: SP.yellowSoft,
              color: SP.yellowDeep,
              fontSize: 12.5,
              lineHeight: 1.5,
            }}
          >
            {" " + uiText("ℹ️ За") + " "}{dayjs(month + '-01').format('MMMM')} {" " + uiText("ещё нет оплат и расходов — поэтому доход, прибыль и маржа показывают 0. Цифры появятся, как только отметите оплаты на странице «Оплата».") + " "}</div>
        )}

        {finances.length === 0 ? (
          <SproutEmpty
            icon={<LayoutGrid size={28} strokeWidth={1.8} />}
            title={uiText("Классов пока нет")}
            description={
              uiText("Создайте первый класс — 1А, 5Б или 11А")
            }
            minHeight={220}
          />
        ) : (
          <>
            {gradeGroups.length > 1 && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                <Button size="small" onClick={() => setOpenGrades(gradeGroups.map((g) => String(g.key)))}>
                  {" " + uiText("Развернуть все") + " "}</Button>
                <Button size="small" onClick={() => setOpenGrades([])}>
                  {" " + uiText("Свернуть все") + " "}</Button>
              </div>
            )}
            <Collapse
              ghost
              className="sp-grade-collapse"
              activeKey={activeGrades}
              onChange={(k) => setOpenGrades(Array.isArray(k) ? (k as string[]) : [k as string])}
              items={gradeGroups.map((gr) => ({
                key: String(gr.key),
                label: gradeHeader(gr),
                children: renderRows(gr.items),
              }))}
            />
          </>
        )}
      </SproutCard>

      {/* Modal */}
      <Modal
        title={
          editing
            ? uiText("Редактировать {0}", L.group)
            : uiText("Новый класс")
        }
        open={modalOpen}
        onOk={submit}
        onCancel={() => setModalOpen(false)}
        okText={editing ? uiText("Сохранить") : uiText("Создать")}
        cancelText={uiText("Отмена")}
        confirmLoading={submitting}
        destroyOnClose
      >
        <Form layout="vertical" form={form}>
          <Form.Item
            label={uiText("Название класса")}
            name="name"
            rules={[{ required: true, message: uiText("Введите название") }]}
          >
            <Input placeholder={uiText("Например, 5А")} />
          </Form.Item>
          <Form.Item
            label={uiText("Возрастная категория (опц.)")}
            name="ageRange"
            rules={isSchool ? [] : [{ required: true, message: uiText("Укажите возраст") }]}
          >
            <Input placeholder={uiText("10–11 лет")} />
          </Form.Item>
          {(showPayments || showExpenses) && (
          <Row gutter={12}>
            {showPayments && (
            <Col span={showExpenses ? 12 : 24}>
              <Form.Item
                label={uiText("Ежемесячная плата за {0}", L.student)}
                name="monthlyFee"
              >
                <InputNumber min={0} style={{ width: '100%' }} addonAfter={uiText("сомони")} />
              </Form.Item>
            </Col>
            )}
            {showExpenses && (
            <Col span={showPayments ? 12 : 24}>
              <Form.Item
                label={uiText("Фикс. месячные расходы")}
                name="fixedMonthlyExpense"
                tooltip={uiText("Питание, материалы, доля от аренды")}
              >
                <InputNumber min={0} style={{ width: '100%' }} addonAfter={uiText("сомони")} />
              </Form.Item>
            </Col>
            )}
          </Row>
          )}
          {showHomeroom && (
            <Form.Item
              label={uiText("Классный руководитель")}
              name="homeroomTeacherId"
              tooltip={uiText("Видит сводку по классу, пишет родителям и выдаёт ученикам доступ в кабинет")}
            >
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder={uiText("Выберите учителя")}
                options={teachers.map((t) => ({ value: t.id, label: t.fullName }))}
              />
            </Form.Item>
          )}
          <Form.Item label={uiText("Цвет")} name="color">
            <Select
              options={GROUP_COLORS.map((c) => ({
                value: c,
                label: (
                  <Space>
                    <span
                      style={{
                        display: 'inline-block',
                        width: 14,
                        height: 14,
                        borderRadius: 4,
                        background: c,
                      }}
                    />
                    {c}
                  </Space>
                ),
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>
      {canNewYear && (
        <SchoolYearTransitionModal
          open={yearOpen}
          onClose={() => setYearOpen(false)}
          onDone={() => refreshTenantData()}
        />
      )}
    </div>
  )
}

// Suppress unused-vars warning for formatMoney (used in tooltip variants)
void formatMoney
