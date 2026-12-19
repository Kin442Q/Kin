import { uiText } from '../i18n/uiText'
import { useEffect, useState } from 'react'
import {
  Alert,
  App as AntdApp,
  Avatar,
  Button,
  Form,
  Input,
  List,
  Modal,
  Popconfirm,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import {
  DeleteOutlined,
  EditOutlined,
  MailOutlined,
  PhoneOutlined,
  PlusOutlined,
  UserOutlined,
} from '@ant-design/icons'

import { http } from '../api'
import type { Child } from '../types'
import type { ParentRelation } from '../api/parentAccessApi'
import { refreshTenantData } from '../hooks/useTenantSync'
import ParentAccessControl from './ParentAccessControl'

const { Text } = Typography

interface ParentDto {
  id: string
  fullName: string
  email: string
  phone: string | null
  isActive: boolean
}

interface Props {
  open: boolean
  onClose: () => void
  child: Child | null
}

/** Что в карточке про маму и папу: именно с этих номеров уходит SMS. */
interface Card {
  motherName: string
  motherPhone: string
  fatherName: string
  fatherPhone: string
}

const digits = (s?: string | null) => (s ?? '').replace(/\D/g, '')

/**
 * Номер Таджикистана в любом привычном виде: 921234567, 0921234567, 992921234567, 00992921234567.
 * Окончательно номер проверяет сервер при отправке SMS; здесь — чтобы не сохранить заготовку «+992 » или мусор.
 */
export function looksLikeTajikPhone(raw?: string | null): boolean {
  const d = digits(raw)
  return (
    d.length === 9 ||
    (d.length === 10 && d.startsWith('0')) ||
    (d.length === 12 && d.startsWith('992')) ||
    (d.length === 14 && d.startsWith('00992'))
  )
}

interface SlotProps {
  studentId: string
  relation: ParentRelation
  name: string
  phone: string
  onSaved: (name: string, phone: string) => void
  onChanged: () => void
}

/** Мама или папа: номер из карточки и кнопка выдачи доступа по SMS. Телефон можно указать или поправить тут же. */
function ParentSlot({ studentId, relation, name, phone, onSaved, onChanged }: SlotProps) {
  const { message } = AntdApp.useApp()
  const [form] = Form.useForm<{ name?: string; phone: string }>()
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const mother = relation === 'MOTHER'
  const who = mother ? uiText("Мама") : uiText("Папа")

  const startEdit = () => {
    form.setFieldsValue({ name, phone: phone || '+992 ' })
    setEditing(true)
  }

  const save = async () => {
    try {
      const v = await form.validateFields()
      setSaving(true)
      const newName = (v.name ?? '').trim()
      const newPhone = v.phone.trim()
      await http.patch(`/v1/students/${studentId}`, {
        [mother ? 'motherName' : 'fatherName']: newName || undefined,
        [mother ? 'motherPhone' : 'fatherPhone']: newPhone,
      })
      onSaved(newName || name, newPhone)
      setEditing(false)
      message.success(uiText("Номер сохранён. Нажмите «Дать доступ»: родителю придёт SMS"))
    } catch (e: any) {
      if (e?.errorFields) return
      message.error(e?.response?.data?.message || uiText("Не удалось сохранить номер"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div data-testid={`parent-slot-${relation}`} style={{ marginBottom: 16 }}>
      <Space align="center" wrap>
        <Avatar size="small" icon={<UserOutlined />} style={{ background: 'linear-gradient(135deg,#0D7A7C,#3B8FBF)' }} />
        <Text strong>{who}</Text>
        {name && <Text>{name}</Text>}
        {phone ? (
          <Text>
            <PhoneOutlined /> {phone}
          </Text>
        ) : (
          <Text type="secondary">{uiText("Номер не указан")}</Text>
        )}
        {phone && !editing && (
          <Button size="small" type="link" icon={<EditOutlined />} onClick={startEdit}>
            {uiText("Изменить номер")}
          </Button>
        )}
      </Space>

      {!phone && !editing && (
        <Button type="dashed" block icon={<PlusOutlined />} onClick={startEdit} style={{ marginTop: 8 }}>
          {mother ? uiText("Указать номер мамы") : uiText("Указать номер папы")}
        </Button>
      )}

      {editing && (
        <Form form={form} layout="vertical" style={{ marginTop: 8 }} requiredMark={false}>
          <Form.Item name="name" label={mother ? uiText("Имя мамы") : uiText("Имя папы")}>
            <Input prefix={<UserOutlined />} />
          </Form.Item>
          <Form.Item
            name="phone"
            label={mother ? uiText("Телефон мамы") : uiText("Телефон папы")}
            extra={uiText("На этот номер придёт SMS с логином и паролем.")}
            rules={[
              {
                validator: (_, value) =>
                  looksLikeTajikPhone(value)
                    ? Promise.resolve()
                    : Promise.reject(new Error(uiText("Номер указан неверно: нужен номер Таджикистана вида +992 XX XXX XX XX"))),
              },
            ]}
          >
            <Input prefix={<PhoneOutlined />} placeholder="+992 XX XXX XX XX" inputMode="tel" />
          </Form.Item>
          <Space>
            <Button type="primary" loading={saving} onClick={save}>
              {uiText("Сохранить номер")}
            </Button>
            <Button onClick={() => setEditing(false)}>{uiText("Отмена")}</Button>
          </Space>
        </Form>
      )}

      {phone && !editing && (
        <div style={{ marginTop: 8 }}>
          <ParentAccessControl
            key={`${relation}-${digits(phone)}`}
            studentId={studentId}
            relation={relation}
            savedPhone={phone}
            typedPhone={phone}
            onChanged={onChanged}
          />
        </div>
      )}
    </div>
  )
}

export default function ChildParentsModal({ open, onClose, child }: Props) {
  const { message } = AntdApp.useApp()
  const [parents, setParents] = useState<ParentDto[]>([])
  const [loading, setLoading] = useState(false)
  const [card, setCard] = useState<Card>({ motherName: '', motherPhone: '', fatherName: '', fatherPhone: '' })

  const childId = child?.id ?? null
  const childName = child ? `${child.firstName} ${child.lastName}` : ''

  const load = async () => {
    if (!childId) return
    setLoading(true)
    try {
      const res = await http.get<ParentDto[]>(`/v1/students/${childId}/parents`)
      setParents(res.data)
    } catch (e: any) {
      message.error(e?.response?.data?.message || uiText("Не удалось загрузить родителей"))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (open && child) {
      setCard({
        motherName: child.motherName ?? '',
        motherPhone: child.motherPhone ?? '',
        fatherName: child.fatherName ?? '',
        fatherPhone: child.fatherPhone ?? '',
      })
      void load()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, childId])

  const remove = async (parentId: string) => {
    if (!childId) return
    try {
      await http.delete(`/v1/students/${childId}/parents/${parentId}`)
      message.success(uiText("Родитель отвязан от ребёнка"))
      await load()
    } catch (e: any) {
      message.error(e?.response?.data?.message || uiText("Не удалось отвязать"))
    }
  }

  return (
    <Modal
      title={
        <Space>
          <UserOutlined />
          <span>{uiText("Родители ребёнка:") + " "}{childName}</span>
        </Space>
      }
      open={open}
      onCancel={onClose}
      footer={[
        <Button key="close" onClick={onClose}>
          {" " + uiText("Закрыть") + " "}</Button>,
      ]}
      width={620}
      destroyOnClose
    >
      <Alert
        type="info"
        showIcon
        message={uiText("Доступ родителям выдаётся по телефону")}
        description={uiText("Укажите номер мамы или папы и нажмите «Дать доступ»: на номер придёт SMS с логином и паролем. Один номер — один аккаунт, в нём все дети этого номера.")}
        style={{ marginBottom: 16 }}
      />

      {childId && (
        <>
          <ParentSlot
            studentId={childId}
            relation="MOTHER"
            name={card.motherName}
            phone={card.motherPhone}
            onSaved={(name, phone) => {
              setCard((c) => ({ ...c, motherName: name, motherPhone: phone }))
              refreshTenantData()
            }}
            onChanged={() => void load()}
          />
          <ParentSlot
            studentId={childId}
            relation="FATHER"
            name={card.fatherName}
            phone={card.fatherPhone}
            onSaved={(name, phone) => {
              setCard((c) => ({ ...c, fatherName: name, fatherPhone: phone }))
              refreshTenantData()
            }}
            onChanged={() => void load()}
          />
        </>
      )}

      <Typography.Title level={5} style={{ marginTop: 8 }}>
        {uiText("Аккаунты родителей")}
      </Typography.Title>
      <List
        loading={loading}
        dataSource={parents}
        locale={{ emptyText: uiText("Родительских аккаунтов пока нет") }}
        renderItem={(p) => (
          <List.Item
            actions={[
              <Popconfirm
                key="unlink"
                title={uiText("Отвязать родителя?")}
                description={uiText("Аккаунт сохранится, но потеряет доступ к этому ребёнку.")}
                okText={uiText("Отвязать")}
                cancelText={uiText("Отмена")}
                okButtonProps={{ danger: true }}
                onConfirm={() => remove(p.id)}
              >
                <Tooltip title={uiText("Отвязать")}>
                  <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label={uiText("Отвязать")} />
                </Tooltip>
              </Popconfirm>,
            ]}
          >
            <List.Item.Meta
              avatar={
                <Avatar
                  icon={<UserOutlined />}
                  style={{ background: p.isActive ? 'linear-gradient(135deg,#0D7A7C,#3B8FBF)' : '#999' }}
                />
              }
              title={
                <Space>
                  <Text strong>{p.fullName}</Text>
                  {!p.isActive && <Tag>{uiText("заблокирован")}</Tag>}
                </Space>
              }
              description={
                <Space size="small" wrap>
                  {p.phone && (
                    <>
                      <PhoneOutlined /> <Text>{p.phone}</Text>
                    </>
                  )}
                  {!/\.local$/i.test(p.email) && (
                    <>
                      {p.phone && '·'} <MailOutlined /> <Text type="secondary">{p.email}</Text>
                    </>
                  )}
                </Space>
              }
            />
          </List.Item>
        )}
      />
    </Modal>
  )
}
