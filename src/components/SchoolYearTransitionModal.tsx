import { uiText } from '../i18n/uiText'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Input, Modal, Select, Space, Spin, Table, Tag, Typography } from 'antd'
import dayjs from 'dayjs'

import {
  schoolYearApi,
  type ClassAction,
  type ClassChange,
  type TransitionClass,
  type TransitionErrorCode,
  type TransitionPreview,
  type TransitionResult,
} from '../api/schoolYearApi'
import { compareClassNames } from '../lib/classes'

const { Text } = Typography

/** Слово, которое нужно ввести: перевод затрагивает все классы школы сразу. */
export const TRANSITION_WORD = 'ПЕРЕВЕСТИ'
/** Параллели, из которых выбирается последняя: в школе от 1 до 11 классов. */
const GRADES = Array.from({ length: 11 }, (_, i) => i + 1)
const MAX_CLASS_NAME = 50

type Step = 'plan' | 'confirm' | 'done'

/** Ручная правка класса: что с ним сделать и (для «перейти дальше») как назвать. */
interface Edit {
  action: ClassAction
  newName?: string
}

interface Props {
  open: boolean
  onClose: () => void
  /** Перевод выполнен: страница обновляет классы и учеников. */
  onDone: (result: TransitionResult) => void
}

const errorOf = (e: any): { message: string; code?: TransitionErrorCode } => ({
  message:
    e?.response?.data?.message ||
    uiText("Не удалось выполнить перевод. Обновите просмотр и проверьте классы."),
  code: e?.response?.data?.code,
})

const toChanges = (edits: Record<string, Edit>): ClassChange[] =>
  Object.entries(edits).map(([groupId, e]) => ({
    groupId,
    action: e.action,
    ...(e.action === 'PROMOTE' ? { newName: e.newName ?? '' } : {}),
  }))

const norm = (s: string) => s.trim().toLocaleLowerCase()

/**
 * Перевод школы на новый учебный год. Две таблицы: сверху «Прошлый учебный год» — какие классы были,
 * снизу «Новый учебный год» — какими они станут (1А → 2А). В нижней таблице название класса можно
 * поправить, а для класса выбрать «перейти дальше», «выпуск» или «не меняется»; ученика можно оставить
 * на второй год. Каждая правка сразу пересчитывается сервером (ничего при этом не меняется).
 * Потом подтверждение словом «ПЕРЕВЕСТИ» и один запрос: сервер переводит всё одной транзакцией и
 * пишет след в журнал. Просмотр запоминает «отпечаток» классов — если за это время что-то изменилось,
 * сервер откажет. Выполнить перевод можно только в сезон (15 августа – 30 сентября).
 */
export default function SchoolYearTransitionModal({ open, onClose, onDone }: Props) {
  const [lastGrade, setLastGrade] = useState(11)
  const [createFirstGrade, setCreateFirstGrade] = useState(true)
  const [preview, setPreview] = useState<TransitionPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  /** Ошибка правил в правках (два класса с одним названием и т. п.): таблица остаётся, перевод закрыт. */
  const [planError, setPlanError] = useState<string | null>(null)
  const [edits, setEdits] = useState<Record<string, Edit>>({})
  /** То, что директор сейчас печатает в поле названия, пока оно не принято сервером. */
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [repeatIds, setRepeatIds] = useState<Set<string>>(new Set())
  const [acknowledge, setAcknowledge] = useState(false)
  const [step, setStep] = useState<Step>('plan')
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ message: string; code?: TransitionErrorCode } | null>(null)
  const [result, setResult] = useState<TransitionResult | null>(null)
  /** Номер последнего запроса: ответ на устаревший запрос (быстро нажали два раза) отбрасываем. */
  const seq = useRef(0)

  const load = useCallback(
    async (grade: number, firstGrade: boolean, editsNow: Record<string, Edit>, repeatNow: Set<string>) => {
      const mine = ++seq.current
      setLoading(true)
      setLoadError(null)
      setPlanError(null)
      try {
        const p = await schoolYearApi.preview({
          lastGrade: grade,
          createFirstGrade: firstGrade,
          repeatStudentIds: [...repeatNow],
          changes: toChanges(editsNow),
        })
        if (mine !== seq.current) return
        setPreview(p)
        // Отметки «на второй год» оставляем только у тех, кто в классе, который меняется
        const valid = new Set(p.classes.filter((c) => c.action !== 'KEEP').flatMap((c) => c.students.map((s) => s.id)))
        setRepeatIds((prev) => new Set([...prev].filter((id) => valid.has(id))))
        // Принятые сервером названия больше не «черновик»
        setDrafts((prev) => {
          const next = { ...prev }
          for (const c of p.classes) {
            const d = next[c.id]
            if (d !== undefined && (d.trim() === '' || d.trim() === (c.newName ?? ''))) delete next[c.id]
          }
          return next
        })
      } catch (e: any) {
        if (mine !== seq.current) return
        const err = errorOf(e)
        if (e?.response?.status === 400) {
          setPlanError(err.message)
        } else {
          setPreview(null)
          setLoadError(err.message)
        }
      } finally {
        if (mine === seq.current) setLoading(false)
      }
    },
    [],
  )

  // Открыли окно — всё сначала
  useEffect(() => {
    if (!open) return
    setLastGrade(11)
    setCreateFirstGrade(true)
    setEdits({})
    setDrafts({})
    setRepeatIds(new Set())
    setAcknowledge(false)
    setStep('plan')
    setTyped('')
    setBusy(false)
    setError(null)
    setPlanError(null)
    setResult(null)
    void load(11, true, {}, new Set())
  }, [open, load])

  const changeLastGrade = (g: number) => {
    setLastGrade(g)
    setError(null)
    setEdits({})
    setDrafts({})
    void load(g, createFirstGrade, {}, repeatIds)
  }
  const changeFirstGrade = (v: boolean) => {
    setCreateFirstGrade(v)
    setError(null)
    void load(lastGrade, v, edits, repeatIds)
  }

  /** Что сейчас выбрано для класса: правка директора, а если её нет — предложение системы. */
  const actionOf = (c: TransitionClass): ClassAction => edits[c.id]?.action ?? c.action

  const commit = (c: TransitionClass, patch: { action?: ClassAction; newName?: string }) => {
    const action = patch.action ?? actionOf(c)
    const next: Record<string, Edit> = {
      ...edits,
      [c.id]: {
        action,
        ...(action === 'PROMOTE' ? { newName: (patch.newName ?? edits[c.id]?.newName ?? drafts[c.id] ?? c.newName ?? '').trim() } : {}),
      },
    }
    setEdits(next)
    setError(null)
    let nextRepeat = repeatIds
    if (action === 'KEEP') {
      // Класс не меняется — оставлять в нём на второй год некого
      const ids = new Set(c.students.map((s) => s.id))
      nextRepeat = new Set([...repeatIds].filter((id) => !ids.has(id)))
      setRepeatIds(nextRepeat)
    }
    if (action !== 'PROMOTE') {
      setDrafts((d) => {
        const n = { ...d }
        delete n[c.id]
        return n
      })
    }
    void load(lastGrade, createFirstGrade, next, nextRepeat)
  }

  const commitName = (c: TransitionClass) => {
    const draft = drafts[c.id]
    if (draft === undefined || draft.trim() === (c.newName ?? '')) return
    commit(c, { action: 'PROMOTE', newName: draft })
  }

  const resetEdits = () => {
    setEdits({})
    setDrafts({})
    setError(null)
    void load(lastGrade, createFirstGrade, {}, repeatIds)
  }

  const toggleRepeat = (id: string, on: boolean) => {
    const next = new Set(repeatIds)
    if (on) next.add(id)
    else next.delete(id)
    setRepeatIds(next)
    void load(lastGrade, createFirstGrade, edits, next)
  }

  const classes = useMemo(
    () => [...(preview?.classes ?? [])].sort((a, b) => compareClassNames(a.name, b.name)),
    [preview],
  )

  // Названия, которые получат два класса сразу: подсвечиваем поле (сервер всё равно не даст перевести)
  const clashing = useMemo(() => {
    const count = new Map<string, number>()
    const add = (name: string) => count.set(norm(name), (count.get(norm(name)) ?? 0) + 1)
    for (const c of classes) {
      const a = edits[c.id]?.action ?? c.action
      if (a === 'PROMOTE') {
        const name = drafts[c.id] ?? c.newName ?? ''
        if (name.trim()) add(name)
      } else if (a === 'KEEP') add(c.name)
    }
    for (const n of preview?.newClasses ?? []) add(n.name)
    return new Set([...count].filter(([, n]) => n > 1).map(([k]) => k))
  }, [classes, edits, drafts, preview])

  const needAcknowledge = !!preview?.alreadyDoneAt
  const seasonClosed = !!preview && !preview.applyOpen
  const nothingToDo = !!preview && preview.totals.promotedClasses === 0 && preview.totals.graduatedClasses === 0
  const canProceed =
    !!preview && !loading && !planError && !nothingToDo && !seasonClosed && (!needAcknowledge || acknowledge)
  const wordOk = [uiText(TRANSITION_WORD), TRANSITION_WORD].some(
    (w) => typed.trim().toLocaleUpperCase() === w.toLocaleUpperCase(),
  )

  const apply = async () => {
    if (!preview || busy || !wordOk) return
    setBusy(true)
    setError(null)
    try {
      const r = await schoolYearApi.apply({
        lastGrade,
        createFirstGrade,
        repeatStudentIds: [...repeatIds],
        changes: toChanges(edits),
        fingerprint: preview.fingerprint,
        confirm: true,
        ...(needAcknowledge ? { acknowledgeRepeat: acknowledge } : {}),
      })
      setResult(r)
      setStep('done')
      onDone(r)
    } catch (e: any) {
      setError(errorOf(e))
    } finally {
      setBusy(false)
    }
  }

  const refreshPlan = () => {
    setError(null)
    setStep('plan')
    setTyped('')
    void load(lastGrade, createFirstGrade, edits, repeatIds)
  }

  const t = preview?.totals
  const repeatCount = repeatIds.size
  const hasEdits = Object.keys(edits).length > 0

  // ── Подвал ──
  let footer: React.ReactNode
  if (step === 'done') {
    footer = (
      <Button type="primary" onClick={onClose}>
        {uiText("Закрыть")}
      </Button>
    )
  } else if (step === 'confirm') {
    footer = (
      <Space>
        <Button onClick={() => setStep('plan')} disabled={busy}>
          {uiText("Назад")}
        </Button>
        <Button type="primary" danger loading={busy} disabled={!wordOk} onClick={apply}>
          {uiText("Перевести школу")}
        </Button>
      </Space>
    )
  } else {
    footer = (
      <Space>
        <Button onClick={onClose}>{uiText("Отмена")}</Button>
        <Button type="primary" disabled={!canProceed} onClick={() => setStep('confirm')}>
          {uiText("Далее")}
        </Button>
      </Space>
    )
  }

  const renames = preview ? preview.classes.filter((c) => c.action === 'PROMOTE') : []

  return (
    <Modal
      open={open}
      title={step === 'done' ? uiText("Перевод выполнен") : uiText("Перевод на новый учебный год")}
      onCancel={busy ? undefined : onClose}
      closable={!busy}
      maskClosable={false}
      keyboard={!busy}
      width={900}
      footer={footer}
      styles={{ body: { maxHeight: '70vh', overflowY: 'auto' } }}
    >
      {step === 'done' && result ? (
        <DoneView result={result} />
      ) : step === 'confirm' && preview ? (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type="warning"
            showIcon
            message={uiText("Перевод сдвигает все классы школы сразу")}
            description={uiText("Отменить его кнопкой нельзя. Запись о переводе сохранится в журнале: по ней можно вернуть всё вручную.")}
          />
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            <li>{uiText("Классов переходит дальше: {0}", t!.promotedClasses)}</li>
            <li>
              {uiText("Выпускается классов: {0}, учеников: {1}", t!.graduatedClasses, t!.graduatedStudents)}
            </li>
            <li>{uiText("Остаются на второй год: {0}", repeatCount)}</li>
            {renames.length > 0 && (
              <li>{uiText("Новые названия: {0}", renames.map((c) => `${c.name} → ${c.newName}`).join(', '))}</li>
            )}
            {preview.newClasses.length > 0 && (
              <li>
                {uiText("Будут созданы пустые классы: {0}", preview.newClasses.map((n) => n.name).join(', '))}
              </li>
            )}
          </ul>
          <div>
            <div style={{ marginBottom: 6 }}>
              {uiText("Чтобы подтвердить, введите слово")} <Text strong code>{uiText(TRANSITION_WORD)}</Text>
            </div>
            <Input
              autoFocus
              value={typed}
              placeholder={uiText(TRANSITION_WORD)}
              onChange={(e) => setTyped(e.target.value)}
              onPressEnter={apply}
              disabled={busy}
              aria-label={uiText("Слово для подтверждения")}
            />
          </div>
          {error && (
            <Alert
              type="error"
              showIcon
              message={error.message}
              action={
                error.code === 'STALE_PREVIEW' ? (
                  <Button size="small" onClick={refreshPlan}>
                    {uiText("Обновить просмотр")}
                  </Button>
                ) : undefined
              }
            />
          )}
        </Space>
      ) : (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            message={uiText("Каждый класс переходит на следующий: 1А станет 2А, 5Б станет 6Б. Ученики, учителя, расписание и вся история остаются в классе. Последний класс школы выпускается.")}
          />

          {seasonClosed && (
            <Alert
              type="warning"
              showIcon
              message={uiText("Перевод доступен с 15 августа по 30 сентября. Сейчас можно только посмотреть, что изменится.")}
            />
          )}

          <Space wrap size={16}>
            <Space>
              <Text>{uiText("Последний класс школы")}</Text>
              <Select
                value={lastGrade}
                onChange={changeLastGrade}
                style={{ width: 120 }}
                aria-label={uiText("Последний класс школы")}
                options={GRADES.map((g) => ({ value: g, label: uiText("{0} класс", g) }))}
                disabled={loading}
              />
            </Space>
            <Checkbox checked={createFirstGrade} onChange={(e) => changeFirstGrade(e.target.checked)} disabled={loading}>
              {uiText("Создать пустые классы для новых первоклассников")}
            </Checkbox>
          </Space>

          {needAcknowledge && preview && (
            <Alert
              type="warning"
              showIcon
              message={uiText("Перевод уже выполнялся {0}. Повторный перевод сдвинет классы ещё на год.", dayjs(preview.alreadyDoneAt!).format('DD.MM.YYYY'))}
              description={
                <Checkbox checked={acknowledge} onChange={(e) => setAcknowledge(e.target.checked)}>
                  {uiText("Мне нужен повторный перевод")}
                </Checkbox>
              }
            />
          )}

          {loadError && <Alert type="error" showIcon message={loadError} />}

          {!preview && loading ? (
            <div style={{ textAlign: 'center', padding: 24 }}>
              <Spin />
            </div>
          ) : preview ? (
            <>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 6 }}>
                  {uiText("Прошлый учебный год")}
                </Text>
                <PastYearTable classes={classes} />
              </div>

              <div>
                <Space style={{ marginBottom: 6 }} wrap size={[8, 8]}>
                  <Text strong>{uiText("Новый учебный год")}</Text>
                  <Tag color="blue">{uiText("Переходят дальше: {0} кл., {1} уч.", t!.promotedClasses, t!.promotedStudents)}</Tag>
                  <Tag color="gold">{uiText("Выпускаются: {0} кл., {1} уч.", t!.graduatedClasses, t!.graduatedStudents)}</Tag>
                  {t!.keptClasses > 0 && <Tag>{uiText("Без изменений: {0}", t!.keptClasses)}</Tag>}
                  {repeatCount > 0 && <Tag color="purple">{uiText("Остаются на второй год: {0}", repeatCount)}</Tag>}
                </Space>

                {nothingToDo && (
                  <Alert
                    style={{ marginBottom: 8 }}
                    type="warning"
                    showIcon
                    message={uiText("Нет классов с номером параллели: переводить нечего. Названия классов должны начинаться с цифры, например «5А».")}
                  />
                )}

                <NewYearTable
                  classes={classes}
                  newClassNames={preview.newClasses.map((n) => n.name)}
                  loading={loading}
                  actionOf={actionOf}
                  drafts={drafts}
                  clashing={clashing}
                  repeatIds={repeatIds}
                  onDraft={(id, v) => setDrafts((d) => ({ ...d, [id]: v }))}
                  onCommitName={commitName}
                  onAction={(c, action) => commit(c, { action })}
                  onToggleRepeat={toggleRepeat}
                />

                {planError && <Alert style={{ marginTop: 8 }} type="error" showIcon message={planError} />}

                <Space style={{ marginTop: 8 }} size={12} wrap>
                  <Text type="secondary">
                    {uiText("Название нового класса можно изменить, а для класса выбрать: перейти дальше, выпуск или не менять. Ничего не меняется, пока вы не подтвердите перевод.")}
                  </Text>
                  {hasEdits && (
                    <Button size="small" type="link" onClick={resetEdits} disabled={loading}>
                      {uiText("Сбросить правки")}
                    </Button>
                  )}
                </Space>
              </div>
            </>
          ) : null}
        </Space>
      )}
    </Modal>
  )
}

/** Верхняя таблица: какие классы были в прошлом учебном году, по параллелям. Только чтение. */
function PastYearTable({ classes }: { classes: TransitionClass[] }) {
  const rows = useMemo(() => {
    const byGrade = new Map<string, { key: string; grade: number | null; items: TransitionClass[] }>()
    for (const c of classes) {
      const key = c.grade === null ? 'other' : String(c.grade)
      const row = byGrade.get(key) ?? { key, grade: c.grade, items: [] }
      row.items.push(c)
      byGrade.set(key, row)
    }
    return [...byGrade.values()].sort((a, b) => (a.grade ?? 999) - (b.grade ?? 999))
  }, [classes])

  return (
    <Table
      size="small"
      pagination={false}
      rowKey="key"
      dataSource={rows}
      columns={[
        {
          title: uiText("Параллель"),
          width: 150,
          render: (_: unknown, r) => (r.grade === null ? uiText("Другие классы") : uiText("{0} класс", r.grade)),
        },
        {
          title: uiText("Классы"),
          render: (_: unknown, r) => (
            <Space wrap size={[6, 6]}>
              {r.items.map((c) => (
                <Tag key={c.id}>
                  {c.name} · {c.students.length}
                </Tag>
              ))}
            </Space>
          ),
        },
        {
          title: uiText("Учеников"),
          width: 110,
          align: 'right' as const,
          render: (_: unknown, r) => r.items.reduce((n, c) => n + c.students.length, 0),
        },
      ]}
    />
  )
}

type NewYearRow =
  | { key: string; kind: 'class'; c: TransitionClass }
  | { key: string; kind: 'new'; name: string }

/** Нижняя таблица: что станет с каждым классом. Название и действие можно поправить. */
function NewYearTable({
  classes,
  newClassNames,
  loading,
  actionOf,
  drafts,
  clashing,
  repeatIds,
  onDraft,
  onCommitName,
  onAction,
  onToggleRepeat,
}: {
  classes: TransitionClass[]
  newClassNames: string[]
  loading: boolean
  actionOf: (c: TransitionClass) => ClassAction
  drafts: Record<string, string>
  clashing: Set<string>
  repeatIds: Set<string>
  onDraft: (id: string, value: string) => void
  onCommitName: (c: TransitionClass) => void
  onAction: (c: TransitionClass, action: ClassAction) => void
  onToggleRepeat: (studentId: string, on: boolean) => void
}) {
  const rows: NewYearRow[] = [
    ...classes.map((c) => ({ key: c.id, kind: 'class' as const, c })),
    ...newClassNames.map((name, i) => ({ key: `new-${i}`, kind: 'new' as const, name })),
  ]

  const expandable = (r: NewYearRow) => r.kind === 'class' && r.c.students.length > 0 && actionOf(r.c) !== 'KEEP'

  return (
    <Table
      size="small"
      pagination={false}
      rowKey="key"
      dataSource={rows}
      loading={loading}
      columns={[
        {
          title: uiText("Был"),
          width: 110,
          render: (_: unknown, r: NewYearRow) => (r.kind === 'class' ? <Text strong>{r.c.name}</Text> : <Text type="secondary">—</Text>),
        },
        {
          title: uiText("Станет"),
          width: 250,
          render: (_: unknown, r: NewYearRow) => {
            if (r.kind === 'new') {
              return (
                <Space size={6}>
                  <Text strong>{r.name}</Text>
                  <Tag color="green">{uiText("Новый пустой класс")}</Tag>
                </Space>
              )
            }
            const a = actionOf(r.c)
            if (a === 'GRADUATE') return <Tag color="gold">{uiText("Выпуск")}</Tag>
            if (a === 'KEEP') return <Text>{r.c.name}</Text>
            const value = drafts[r.c.id] ?? r.c.newName ?? ''
            return (
              <Input
                size="small"
                style={{ width: 130 }}
                maxLength={MAX_CLASS_NAME}
                value={value}
                status={value.trim() && clashing.has(norm(value)) ? 'error' : undefined}
                aria-label={uiText("Название нового класса")}
                onChange={(e) => onDraft(r.c.id, e.target.value)}
                onBlur={() => onCommitName(r.c)}
                onPressEnter={() => onCommitName(r.c)}
              />
            )
          },
        },
        {
          title: uiText("Что делаем"),
          width: 190,
          render: (_: unknown, r: NewYearRow) =>
            r.kind === 'class' ? (
              <Select
                size="small"
                style={{ width: 170 }}
                value={actionOf(r.c)}
                aria-label={uiText("Что делаем с классом {0}", r.c.name)}
                onChange={(action: ClassAction) => onAction(r.c, action)}
                options={[
                  { value: 'PROMOTE', label: uiText("Перейти дальше") },
                  { value: 'GRADUATE', label: uiText("Выпуск") },
                  { value: 'KEEP', label: uiText("Не меняется") },
                ]}
              />
            ) : null,
        },
        {
          title: uiText("Учеников"),
          align: 'right' as const,
          render: (_: unknown, r: NewYearRow) => {
            if (r.kind === 'new') return <Text type="secondary">—</Text>
            const marked = r.c.students.filter((s) => repeatIds.has(s.id)).length
            return (
              <Space size={6}>
                {marked > 0 && <Tag color="purple">{uiText("Остаются: {0}", marked)}</Tag>}
                <span>{r.c.students.length}</span>
              </Space>
            )
          },
        },
      ]}
      expandable={{
        rowExpandable: expandable,
        expandedRowRender: (r: NewYearRow) =>
          r.kind === 'class' ? (
            <div>
              <Text type="secondary" style={{ display: 'block', marginBottom: 6 }}>
                {actionOf(r.c) === 'GRADUATE'
                  ? uiText("Ученики получат статус «Выпустился». Отметьте тех, кто остаётся ещё на год: они перейдут в «{0}» следующего года.", r.c.name)
                  : uiText("Отметьте тех, кто остаётся на второй год: они будут учиться в «{0}» следующего года.", r.c.name)}
              </Text>
              <div style={{ display: 'grid', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
                {r.c.students.map((s) => (
                  <Checkbox key={s.id} checked={repeatIds.has(s.id)} onChange={(e) => onToggleRepeat(s.id, e.target.checked)}>
                    {s.name}
                  </Checkbox>
                ))}
              </div>
            </div>
          ) : null,
      }}
    />
  )
}

function DoneView({ result }: { result: TransitionResult }) {
  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Alert type="success" showIcon message={uiText("Школа переведена на новый учебный год")} />
      <ul style={{ margin: 0, paddingLeft: 20 }}>
        <li>{uiText("Переименовано классов: {0}", result.promotedClasses)}</li>
        <li>{uiText("Выпущено учеников: {0} (классов: {1})", result.graduatedStudents, result.graduatedClasses)}</li>
        <li>{uiText("Остались на второй год: {0}", result.repeatedStudents)}</li>
        {result.createdClasses.length > 0 && (
          <li>{uiText("Созданы пустые классы: {0}", result.createdClasses.map((c) => c.name).join(', '))}</li>
        )}
      </ul>
      <div>
        <Text strong>{uiText("Что сделать дальше")}</Text>
        <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
          <li>{uiText("Создайте четверти нового учебного года в разделе «Учебные периоды».")}</li>
          <li>{uiText("Добавьте новых первоклассников в созданные пустые классы: по одному или списком из Excel.")}</li>
          <li>{uiText("Проверьте классных руководителей, расписание и доступ учителей: они остаются за классами, а не за учениками.")}</li>
        </ul>
      </div>
    </Space>
  )
}
