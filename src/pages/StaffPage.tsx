import { uiLanguage, uiText } from '../i18n/uiText'
import { useEffect, useMemo, useState } from 'react'
import {
  Avatar,
  Button,
  Card,
  Col,
  DatePicker,
  Drawer,
  Form,
  Grid,
  Input,
  InputNumber,
  Popconfirm,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  App as AntdApp,
  Tooltip,
  Switch,
  Segmented,
  Divider,
} from 'antd'
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  SearchOutlined,
  PhoneOutlined,
  MailOutlined,
  LockOutlined,
} from '@ant-design/icons'
import { motion } from 'framer-motion'
import dayjs from 'dayjs'

import { Users } from 'lucide-react'
import { SproutPageHeader } from '../components/sprout'
import StatCard from '../components/ui/StatCard'
import { useDataStore } from '../store/dataStore'
import { formatDate, formatMoney } from '../lib/format'
import { http } from '../api'
import { accessApi, type AccessGrant } from '../api/accessApi'
import AccessResultModal from '../components/AccessResultModal'
import {
  toBackendPosition,
  toRussianPosition,
  StaffPositionEnum,
} from '../lib/positionMap'
import { POSITIONS, Position, Staff } from '../types'

// Все должности доступны на этой странице
// При position='Воспитатель' автоматически предлагается создать учётку для входа
const STAFF_POSITIONS = POSITIONS

interface StaffApi {
  id: string
  firstName: string
  lastName: string
  middleName: string | null
  position: StaffPositionEnum
  phone: string
  email: string | null
  groupId: string | null
  salary: number | string
  hireDate: string
  createdAt: string
  userId: string | null
  user: {
    id: string
    email: string
    role: 'TEACHER' | 'ADMIN' | 'SUPER_ADMIN'
    isActive: boolean
    salaryMode: 'HOURLY' | 'FIXED'
    hourlyRate: number | null
    monthlySalaryFixed: number | null
    workNorm: number
    terminalCode: string | null
  } | null
}

const { Text } = Typography
const { useBreakpoint } = Grid

export default function StaffPage() {
  const { message } = AntdApp.useApp()
  const screens = useBreakpoint()
  const isMobile = !screens.md
  const groups = useDataStore((s) => s.groups)

  const [staffApi, setStaffApi] = useState<StaffApi[]>([])
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [search, setSearch] = useState('')
  const [posFilter, setPosFilter] = useState<Position | undefined>()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<Staff | null>(null)
  const [form] = Form.useForm()
  const emailDraft = Form.useWatch('email', form) as string | undefined
  // Итог выдачи доступа: письмо ушло или не ушло (тогда можно отправить ещё раз)
  const [access, setAccess] = useState<{ grant: AccessGrant; userId: string } | null>(null)

  const loadStaff = async () => {
    try {
      setLoading(true)
      const res = await http.get<StaffApi[]>('/v1/staff')
      setStaffApi(res.data)
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        uiText("Не удалось загрузить сотрудников")
      message.error(msg)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadStaff()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Преобразуем API данные → формат UI (с русскими позициями)
  const staff: Staff[] = useMemo(
    () =>
      staffApi.map((s) => ({
        id: s.id,
        firstName: s.firstName,
        lastName: s.lastName,
        middleName: s.middleName || undefined,
        position: toRussianPosition(s.position) as Position,
        phone: s.phone,
        email: s.email || undefined,
        groupId: s.groupId || undefined,
        salary: Number(s.salary) || 0,
        hireDate: s.hireDate.slice(0, 10),
        createdAt: s.createdAt,
      })),
    [staffApi, uiLanguage()],
  )

  const list = useMemo(() => {
    let r = staff
    if (posFilter) r = r.filter((s) => s.position === posFilter)
    if (search.trim()) {
      const q = search.toLowerCase()
      r = r.filter((s) =>
        (
          s.firstName +
          ' ' +
          s.lastName +
          ' ' +
          s.phone +
          ' ' +
          (s.email || '')
        )
          .toLowerCase()
          .includes(q),
      )
    }
    return r
  }, [staff, posFilter, search, uiLanguage()])

  const totalSalary = staff.reduce((sum, s) => sum + (s.salary || 0), 0)

  const openCreate = () => {
    setEditing(null)
    form.resetFields()
    form.setFieldsValue({
      position: uiText("Помощник воспитателя"),
      hireDate: dayjs(),
      salary: 3500,
      canLogin: false,
      role: 'TEACHER',
      salaryMode: 'HOURLY',
      workNorm: 176,
      phone: '+992 ',
    })
    setDrawerOpen(true)
  }

  const openEdit = (s: Staff) => {
    setEditing(s)
    // Подтягиваем связанную учётку (user) из staffApi, если есть
    const apiRow = staffApi.find((row) => row.id === s.id)
    const u = apiRow?.user
    form.setFieldsValue({
      ...s,
      hireDate: dayjs(s.hireDate),
      canLogin: !!apiRow?.userId,
      role: u?.role || 'TEACHER',
      salaryMode: u?.salaryMode || 'HOURLY',
      hourlyRate: u?.hourlyRate ?? undefined,
      monthlySalaryFixed: u?.monthlySalaryFixed ?? undefined,
      workNorm: u?.workNorm ?? 176,
      terminalCode: u?.terminalCode ?? '',
    })
    setDrawerOpen(true)
  }

  const submit = async () => {
    try {
      const v = await form.validateFields()
      setSubmitting(true)

      const body: Record<string, unknown> = {
        firstName: v.firstName,
        lastName: v.lastName,
        middleName: v.middleName || undefined,
        position: toBackendPosition(v.position),
        phone: v.phone,
        email: v.email || undefined,
        groupId: v.groupId || null,
        salary: Number(v.salary) || 0,
        hireDate: dayjs(v.hireDate).format('YYYY-MM-DD'),
      }

      // Если включена учётка для входа — добавляем поля логина и зарплаты
      if (v.canLogin) {
        body.canLogin = true
        body.role = v.role || 'TEACHER'
        body.salaryMode = v.salaryMode || 'HOURLY'
        if (v.hourlyRate !== undefined && v.hourlyRate !== null)
          body.hourlyRate = Number(v.hourlyRate)
        if (v.monthlySalaryFixed !== undefined && v.monthlySalaryFixed !== null)
          body.monthlySalaryFixed = Number(v.monthlySalaryFixed)
        body.workNorm = Number(v.workNorm) || 176
        if (v.terminalCode) body.terminalCode = v.terminalCode
      }

      let saved: { access?: AccessGrant | null; user?: { id: string } | null } | undefined
      if (editing) {
        saved = (await http.patch(`/v1/staff/${editing.id}`, body)).data
        message.success(uiText("Сотрудник обновлён"))
      } else {
        saved = (await http.post('/v1/staff', body)).data
        message.success(uiText("Сотрудник добавлен"))
      }

      setDrawerOpen(false)
      if (saved?.access && saved.user?.id) {
        setAccess({ grant: saved.access, userId: saved.user.id })
      }
      await loadStaff()
    } catch (err: any) {
      if (err?.errorFields) return
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        uiText("Не удалось сохранить сотрудника")
      message.error(msg)
    } finally {
      setSubmitting(false)
    }
  }

  /** id аккаунта редактируемого сотрудника (если у него есть вход в систему). */
  const editingUserId = editing ? staffApi.find((row) => row.id === editing.id)?.user?.id : undefined
  /** Почта, под которой человек входит сейчас. Если её меняют в форме — письмо уйдёт на новый адрес. */
  const loginEmail = editing ? staffApi.find((row) => row.id === editing.id)?.user?.email : undefined
  const newLoginEmail = emailDraft?.trim() ?? ''
  const emailWillChange = !!loginEmail && !!newLoginEmail && newLoginEmail.toLowerCase() !== loginEmail.toLowerCase()

  const sendLink = async () => {
    if (!editing || !editingUserId) return
    try {
      const grant = await accessApi.sendLink(editingUserId)
      setDrawerOpen(false)
      setAccess({ grant, userId: editingUserId })
    } catch (err: any) {
      message.error(err?.response?.data?.message || uiText("Не удалось отправить письмо"))
    }
  }

  const removeStaff = async (id: string) => {
    try {
      await http.delete(`/v1/staff/${id}`)
      message.success(uiText("Сотрудник удалён"))
      await loadStaff()
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        uiText("Не удалось удалить сотрудника")
      message.error(msg)
    }
  }

  return (
    <div>
      <SproutPageHeader
        title={uiText("Сотрудники")}
        icon={<Users size={22} strokeWidth={2} />}
        iconAccent="mint"
        description={uiText("Управление персоналом и зарплатами")}
        actions={
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {" " + uiText("Новый сотрудник") + " "}</Button>
        }
      />

      <Row gutter={[16, 16]}>
        <Col xs={12} md={8}>
          <StatCard title={uiText("Всего сотрудников")} value={staff.length} variant="primary" />
        </Col>
        <Col xs={12} md={8}>
          <StatCard
            title={uiText("Воспитателей")}
            value={staff.filter((s) => s.position === 'Воспитатель').length}
            variant="success"
          />
        </Col>
        <Col xs={24} md={8}>
          <StatCard title={uiText("ФОТ в месяц")} value={totalSalary} format="money" variant="warning" />
        </Col>
      </Row>

      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="mt-4"
      >
        <Card className="glass" bordered={false}>
          <Row gutter={[12, 12]} className="mb-3">
            <Col xs={24} md={12}>
              <Input
                allowClear
                prefix={<SearchOutlined />}
                placeholder={uiText("Поиск по имени, телефону, email")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </Col>
            <Col xs={24} md={8}>
              <Select
                allowClear
                style={{ width: '100%' }}
                placeholder={uiText("Все должности")}
                value={posFilter}
                onChange={(v) => setPosFilter(v as Position | undefined)}
                options={STAFF_POSITIONS.map((p) => ({ value: p, label: uiText(p) }))}
              />
            </Col>
          </Row>

          <Table
            rowKey="id"
            loading={loading}
            dataSource={list}
            pagination={{ pageSize: 10 }}
            scroll={{ x: 800 }}
            columns={[
              {
                title: uiText("Сотрудник"),
                key: 'fio',
                render: (_, s: Staff) => {
                  const apiRow = staffApi.find((r) => r.id === s.id)
                  const hasLogin = !!apiRow?.userId
                  return (
                    <Space>
                      <Avatar
                        size={36}
                        style={{
                          background: 'linear-gradient(135deg,#0D7A7C,#075B5D)',
                        }}
                      >
                        {s.firstName[0]}
                      </Avatar>
                      <div>
                        <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                          {s.lastName} {s.firstName}
                          {hasLogin && (
                            <Tooltip title={uiText("Может входить в систему")}>
                              <Tag
                                style={{
                                  background: 'var(--sp-primary-soft)',
                                  color: '#075B5D',
                                  border: 'none',
                                  fontSize: 10,
                                  margin: 0,
                                }}
                              >
                                {" " + uiText("🔑 вход") + " "}</Tag>
                            </Tooltip>
                          )}
                        </div>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {" " + uiText("с даты") + " "}{formatDate(s.hireDate)}
                        </Text>
                      </div>
                    </Space>
                  )
                },
              },
              {
                title: uiText("Должность"),
                dataIndex: 'position',
                render: (v) => <Tag color="geekblue">{uiText(v)}</Tag>,
              },
              {
                title: uiText("Группа"),
                dataIndex: 'groupId',
                render: (v?: string) => {
                  if (!v) return <Tag>—</Tag>
                  const g = groups.find((x) => x.id === v)
                  return g ? <Tag color="purple">{g.name}</Tag> : <Tag>—</Tag>
                },
              },
              {
                title: uiText("Контакты"),
                key: 'contacts',
                render: (_, s) => (
                  <div className="text-xs">
                    <div>
                      <PhoneOutlined /> {s.phone}
                    </div>
                    {s.email && (
                      <div>
                        <MailOutlined /> {s.email}
                      </div>
                    )}
                  </div>
                ),
              },
              {
                title: uiText("Зарплата"),
                dataIndex: 'salary',
                sorter: (a, b) => (a.salary || 0) - (b.salary || 0),
                render: (v: number) => <Text strong>{formatMoney(v)}</Text>,
              },
              {
                title: '',
                key: 'actions',
                render: (_, s) => (
                  <Space>
                    <Tooltip title={uiText("Редактировать")}>
                      <Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEdit(s)} />
                    </Tooltip>
                    <Popconfirm
                      title={uiText("Удалить сотрудника?")}
                      onConfirm={() => removeStaff(s.id)}
                    >
                      <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
        </Card>
      </motion.div>

      <Drawer
        title={editing ? uiText("Редактировать сотрудника") : uiText("Новый сотрудник")}
        width={isMobile ? '100%' : 460}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        destroyOnClose
        extra={
          <Space>
            <Button onClick={() => setDrawerOpen(false)}>{uiText("Отмена")}</Button>
            <Button type="primary" loading={submitting} onClick={submit}>
              {" " + uiText("Сохранить") + " "}</Button>
          </Space>
        }
      >
        <Form
          layout="vertical"
          form={form}
          onValuesChange={(changed) => {
            // Если выбрали Воспитателя — автоматически предлагаем учётку
            if (
              changed.position === 'Воспитатель' &&
              !form.getFieldValue('canLogin')
            ) {
              form.setFieldsValue({ canLogin: true })
            }
          }}
        >
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="lastName" label={uiText("Фамилия")} rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="firstName" label={uiText("Имя")} rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="position" label={uiText("Должность")} rules={[{ required: true }]}>
            <Select options={STAFF_POSITIONS.map((p) => ({ value: p, label: uiText(p) }))} />
          </Form.Item>
          <Form.Item name="groupId" label={uiText("Группа (если применимо)")}>
            <Select
              allowClear
              options={groups.map((g) => ({ value: g.id, label: g.name }))}
              placeholder={uiText("Выберите группу")}
            />
          </Form.Item>
          <Form.Item name="phone" label={uiText("Телефон")} rules={[{ required: true }]}>
            <Input prefix={<PhoneOutlined />} placeholder="+992 ..." />
          </Form.Item>
          <Form.Item
            name="email"
            label="Email"
            dependencies={['canLogin']}
            extra={
              emailWillChange ? (
                <Text type="warning">
                  {uiText("Вход переключится на новый адрес сразу после сохранения. Ссылка для пароля уйдёт на {0}: доступ к старой почте не нужен.", newLoginEmail)}
                </Text>
              ) : (
                uiText("Если сотруднику нужен вход в систему, на этот адрес придёт письмо со ссылкой: пароль он придумает сам. Пароль вы не задаёте и не видите.")
              )
            }
            rules={[
              { type: 'email', message: uiText("Некорректный email") },
              ({ getFieldValue }) => ({
                validator: (_, value) =>
                  getFieldValue('canLogin') && !editing && !value?.trim()
                    ? Promise.reject(new Error(uiText("Укажите email — на него придёт приглашение со ссылкой")))
                    : Promise.resolve(),
              }),
            ]}
          >
            <Input prefix={<MailOutlined />} placeholder="optional@example.com" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="salary" label={uiText("Базовая зарплата")}>
                <InputNumber min={0} style={{ width: '100%' }} addonAfter={uiText("сом")} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="hireDate" label={uiText("Дата найма")} rules={[{ required: true }]}>
                <DatePicker style={{ width: '100%' }} format="DD.MM.YYYY" />
              </Form.Item>
            </Col>
          </Row>

          {/* ─── Раздел: учётная запись для входа в систему ─── */}
          <Divider style={{ margin: '8px 0 14px' }}>
            <LockOutlined /> {" " + uiText("Учётная запись") + " "}</Divider>
          <Form.Item
            name="canLogin"
            label={uiText("Может входить в систему")}
            valuePropName="checked"
            tooltip={uiText("Включите, если сотрудник должен иметь логин (для воспитателей — обязательно)")}
          >
            <Switch />
          </Form.Item>

          <Form.Item
            shouldUpdate={(prev, cur) => prev.canLogin !== cur.canLogin}
            noStyle
          >
            {({ getFieldValue }) =>
              getFieldValue('canLogin') ? (
                <>
                  <Form.Item name="role" label={uiText("Роль")} rules={[{ required: true }]}>
                    <Select
                      options={[
                        { value: 'TEACHER', label: uiText("👨‍🏫 Учитель") },
                        { value: 'ADMIN', label: uiText("👤 Администратор") },
                      ]}
                    />
                  </Form.Item>

                  {editing && editingUserId && (
                    <Popconfirm
                      title={uiText("Отправить ссылку для пароля?")}
                      description={uiText("Человеку уйдёт письмо со ссылкой: он сам задаст новый пароль. Вам пароль не показывается.")}
                      okText={uiText("Отправить")}
                      cancelText={uiText("Отмена")}
                      onConfirm={sendLink}
                    >
                      <Button style={{ marginBottom: 16 }}>{uiText("Отправить ссылку для пароля")}</Button>
                    </Popconfirm>
                  )}

                  <Divider style={{ margin: '8px 0 14px' }} orientation="left">
                    {" " + uiText("Зарплата (для табеля)") + " "}</Divider>
                  <Form.Item name="salaryMode" label={uiText("Режим оплаты")}>
                    <Segmented
                      block
                      options={[
                        { label: uiText("⏱ Почасовая"), value: 'HOURLY' },
                        { label: uiText("💼 Фикс. оклад"), value: 'FIXED' },
                      ]}
                    />
                  </Form.Item>
                  <Row gutter={12}>
                    <Col span={12}>
                      <Form.Item name="hourlyRate" label={uiText("Ставка в час")}>
                        <InputNumber
                          min={0}
                          style={{ width: '100%' }}
                          addonAfter={uiText("сом/ч")}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item name="monthlySalaryFixed" label={uiText("Фикс. оклад")}>
                        <InputNumber
                          min={0}
                          style={{ width: '100%' }}
                          addonAfter={uiText("сом/мес")}
                        />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Row gutter={12}>
                    <Col span={12}>
                      <Form.Item name="workNorm" label={uiText("Норма часов/мес")}>
                        <InputNumber
                          min={1}
                          style={{ width: '100%' }}
                          addonAfter={uiText("ч")}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item
                        name="terminalCode"
                        label={uiText("Код терминала")}
                        tooltip={uiText("Код сотрудника на физическом терминале Face-ID")}
                      >
                        <Input placeholder="T001" />
                      </Form.Item>
                    </Col>
                  </Row>
                </>
              ) : null
            }
          </Form.Item>
        </Form>
      </Drawer>

      <AccessResultModal
        grant={access?.grant ?? null}
        onRetry={access ? () => accessApi.sendLink(access.userId) : undefined}
        onClose={() => setAccess(null)}
      />
    </div>
  )
}
