import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import dayjs from 'dayjs'

// Четверть вокруг сегодняшнего дня: в журнале есть и прошедшие, и будущие уроки.
const TERM = vi.hoisted(() => ({ id: 't1', name: 'Четверть', type: 'QUARTER', startDate: '', endDate: '' }))

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(async () => ({ data: {} })),
  delete: vi.fn(async () => ({ data: {} })),
}))
vi.mock('../api', () => ({ http }))
vi.mock('../api/termsApi', () => ({ termsApi: { list: async () => [TERM] } }))
vi.mock('../api/termGradesApi', () => ({
  termGradesApi: { list: async () => ({ scaleMax: 5, items: [] }), set: vi.fn(), reset: vi.fn() },
}))

import { App as AntdApp } from 'antd'
import GradesPage from './GradesPage'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'
import type { Role } from '../types'

const day = (offset: number) => dayjs().add(offset, 'day').format('YYYY-MM-DD')
const PAST = day(-3)
const GRADED = day(-2)
const FUTURE = day(3)
TERM.startDate = day(-10)
TERM.endDate = day(10)

/** Отметки «на сервере»: ученик|дата → статус. */
let marks: Record<string, string>
/** Пропуски уроков «на сервере»: ученик|дата|предмет. */
let lessonMarks: Set<string>
/** Сервер не отвечает на запрос пропусков (например, лимит запросов). */
let absencesFail = false

const signIn = (role: Role, features?: string[]) =>
  useAuthStore.setState({
    user: { id: 'u1', fullName: 'Тест', email: 't@x.tj', role, kindergartenId: 'k1', features } as never,
    token: 'tok',
  })

async function pickOption(container: HTMLElement, selectIndex: number, optionText: string) {
  const selects = container.querySelectorAll('.ant-select')
  fireEvent.mouseDown(selects[selectIndex].querySelector('.ant-select-selector') as Element)
  const option = await screen.findByTitle(optionText, undefined, { timeout: 4000 })
  fireEvent.click(option)
}

async function openJournal() {
  const view = render(
    <AntdApp>
      <GradesPage />
    </AntdApp>,
  )
  await waitFor(() => expect(view.container.querySelectorAll('.ant-select').length).toBe(3), { timeout: 4000 })
  await pickOption(view.container, 0, '5А')
  await pickOption(view.container, 1, 'Алгебра')
  await waitFor(() => expect(cell(view.container, 0, GRADED)).not.toBeNull(), { timeout: 4000 })
  return view
}

/** Клетка журнала: строка ученика и дата. Колонки-даты берутся из оценок (расписания в тесте нет). */
const cell = (container: HTMLElement, row: number, date: string) =>
  container.querySelectorAll('table.gj tbody tr')[row]?.querySelector(`td[data-date="${date}"]`) as HTMLElement

const dialog = () => screen.getByRole('dialog')
const lessonButton = () => within(dialog()).queryByRole('button', { name: /Не был на уроке/ })
const dayButton = () => within(dialog()).queryByRole('button', { name: /Не был весь день/ })

describe('Журнал оценок: «не был»', { timeout: 30_000 }, () => {
  beforeEach(() => {
    marks = { [`c2|${PAST}`]: 'ABSENT' }
    lessonMarks = new Set()
    http.post.mockReset().mockImplementation((async (
      url: string,
      body: { studentId: string; date: string; status: string; subjectId: string; absent: boolean },
    ) => {
      if (url === '/v1/attendance/mark') marks[`${body.studentId}|${body.date}`] = body.status
      if (url === '/v1/attendance/lesson') {
        const key = `${body.studentId}|${body.date}|${body.subjectId}`
        if (body.absent) lessonMarks.add(key)
        else lessonMarks.delete(key)
      }
      return { data: {} }
    }) as never)
    http.get.mockReset()
    absencesFail = false
    http.get.mockImplementation(async (url: string, config?: { params: { from?: string; to?: string; subjectId?: string } }) => {
      if (url === '/v1/subjects') {
        return { data: [{ id: 's1', name: 'Алгебра', color: '#3B8FBF' }, { id: 's2', name: 'Физика', color: '#3B8FBF' }] }
      }
      // Оценки в трёх датах дают три колонки; у c1 за PAST оценки нет.
      if (url === '/v1/grades') {
        return {
          data: [
            { id: 'g-past', studentId: 'c3', subjectId: 's1', value: 4, type: 'CLASSWORK', date: PAST, comment: null },
            { id: 'g-graded', studentId: 'c1', subjectId: 's1', value: 5, type: 'CLASSWORK', date: GRADED, comment: null },
            { id: 'g-future', studentId: 'c3', subjectId: 's1', value: 3, type: 'CLASSWORK', date: FUTURE, comment: null },
          ],
        }
      }
      // Пропуски за период одним запросом: всё, кроме «присутствует».
      if (url === '/v1/attendance/absences') {
        if (absencesFail) throw new Error('429')
        const { from = '', to = '', subjectId } = config?.params ?? {}
        const at = (key: string) => ({ studentId: key.split('|')[0], date: `${key.split('|')[1]}T00:00:00.000Z` })
        return {
          data: [
            ...Object.entries(marks).map(([key, status]) => ({ ...at(key), status })),
            ...[...lessonMarks]
              .filter((key) => key.split('|')[2] === subjectId)
              .map((key) => ({ ...at(key), status: 'ABSENT', lesson: true })),
          ].filter((m) => m.status !== 'PRESENT' && m.date.slice(0, 10) >= from && m.date.slice(0, 10) <= to),
        }
      }
      return { data: [] }
    })
    signIn('TEACHER')
    useDataStore.setState({
      groups: [{ id: 'g1', name: '5А' }] as never,
      children: [
        { id: 'c1', firstName: 'Шер', lastName: 'Рустамов', groupId: 'g1' },
        { id: 'c2', firstName: 'Нигина', lastName: 'Саидова', groupId: 'g1' },
        { id: 'c3', firstName: 'Амина', lastName: 'Раҳимова', groupId: 'g1' },
      ] as never,
    })
  })

  it('«не был на уроке» — «н» только в этом предмете, посещаемость дня не пишется', async () => {
    const { container } = await openJournal()
    fireEvent.click(cell(container, 0, PAST))

    fireEvent.click(lessonButton() as HTMLElement)

    await waitFor(() =>
      expect(http.post).toHaveBeenCalledWith('/v1/attendance/lesson', {
        studentId: 'c1',
        subjectId: 's1',
        date: PAST,
        absent: true,
      }),
    )
    await waitFor(() => expect(cell(container, 0, PAST).querySelector('.gj-absent')?.textContent).toBe('н'))
    expect(http.post).toHaveBeenCalledTimes(1)

    // другой предмет: пропуска урока там нет, а пропуск всего дня есть
    await pickOption(container, 1, 'Физика')
    await waitFor(() => expect(cell(container, 0, PAST).querySelector('.gj-absent')).toBeNull())
    await waitFor(() => expect(cell(container, 1, PAST).querySelector('.gj-absent')).not.toBeNull())
  })

  it('пропуск урока снимается как пропуск урока', async () => {
    lessonMarks.add(`c1|${PAST}|s1`)
    const { container } = await openJournal()
    await waitFor(() => expect(cell(container, 0, PAST).querySelector('.gj-absent')).not.toBeNull())

    fireEvent.click(cell(container, 0, PAST))
    expect(within(dialog()).getByText('Не был на уроке')).toBeInTheDocument()
    fireEvent.click(within(dialog()).getByRole('button', { name: /Убрать отметку/ }))

    await waitFor(() =>
      expect(http.post).toHaveBeenCalledWith('/v1/attendance/lesson', {
        studentId: 'c1',
        subjectId: 's1',
        date: PAST,
        absent: false,
      }),
    )
    await waitFor(() => expect(cell(container, 0, PAST).querySelector('.gj-absent')).toBeNull())
  })

  it('«не был весь день» из клетки прошедшего урока — отметка посещаемости, в клетке «н»', async () => {
    const { container } = await openJournal()
    fireEvent.click(cell(container, 0, PAST))

    fireEvent.click(dayButton() as HTMLElement)

    await waitFor(() =>
      expect(http.post).toHaveBeenCalledWith('/v1/attendance/mark', { studentId: 'c1', date: PAST, status: 'ABSENT' }),
    )
    await waitFor(() => expect(cell(container, 0, PAST).querySelector('.gj-absent')?.textContent).toBe('н'))
    // оценка при этом не ставится
    expect(http.post).toHaveBeenCalledTimes(1)
  })

  it('нажатие на «н» позволяет убрать отметку: ученик становится присутствующим', async () => {
    const { container } = await openJournal()
    await waitFor(() => expect(cell(container, 1, PAST).querySelector('.gj-absent')).not.toBeNull())

    fireEvent.click(cell(container, 1, PAST))
    expect(within(dialog()).getByText('Не был весь день')).toBeInTheDocument()
    expect(http.post).not.toHaveBeenCalled()
    fireEvent.click(within(dialog()).getByRole('button', { name: /Убрать отметку/ }))

    await waitFor(() =>
      expect(http.post).toHaveBeenCalledWith('/v1/attendance/mark', { studentId: 'c2', date: PAST, status: 'PRESENT' }),
    )
    await waitFor(() => expect(cell(container, 1, PAST).querySelector('.gj-absent')).toBeNull())
  })

  it('отметки читаются одним запросом на весь период, а не по запросу на каждый урок', async () => {
    const { container } = await openJournal()
    await waitFor(() => expect(cell(container, 1, PAST).querySelector('.gj-absent')).not.toBeNull())

    const calls = http.get.mock.calls.filter(([url]) => String(url).startsWith('/v1/attendance'))
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('/v1/attendance/absences')
    expect(calls[0][1]).toEqual({ params: { groupId: 'g1', from: PAST, to: FUTURE, subjectId: 's1' } })
  })

  it('отметки не загрузились (ошибка сервера) — «н» не пропадают, учитель видит предупреждение', async () => {
    const { container } = await openJournal()
    await waitFor(() => expect(cell(container, 1, PAST).querySelector('.gj-absent')).not.toBeNull())

    absencesFail = true
    fireEvent.click(cell(container, 0, PAST))
    fireEvent.click(dayButton() as HTMLElement)
    await waitFor(() =>
      expect(http.post).toHaveBeenCalledWith('/v1/attendance/mark', { studentId: 'c1', date: PAST, status: 'ABSENT' }),
    )

    expect(await screen.findByText('Не удалось загрузить отметки «не был»')).toBeInTheDocument()
    expect(cell(container, 0, PAST).querySelector('.gj-absent')?.textContent).toBe('н')
    expect(cell(container, 1, PAST).querySelector('.gj-absent')?.textContent).toBe('н')
  })

  it('на будущий день «не был» поставить нельзя', async () => {
    const { container } = await openJournal()
    fireEvent.click(cell(container, 0, FUTURE))

    await waitFor(() => expect(dayButton()).toBeDisabled())
    expect(lessonButton()).toBeDisabled()
    expect(within(dialog()).getByText('«Не был» нельзя поставить на будущий день.')).toBeInTheDocument()
  })

  it('если за день уже есть оценка, «не был» поставить нельзя', async () => {
    const { container } = await openJournal()
    fireEvent.click(cell(container, 0, PAST))
    await waitFor(() => expect(lessonButton()).toBeEnabled())

    // клетка с оценкой окно не открывает, поэтому меняем дату прямо в окне на день, где у c1 оценка уже есть
    const date = dialog().querySelector('.ant-picker input') as HTMLInputElement
    fireEvent.mouseDown(date)
    fireEvent.focus(date)
    fireEvent.change(date, { target: { value: GRADED.split('-').reverse().join('.') } })
    fireEvent.keyDown(date, { key: 'Enter', keyCode: 13 })

    await waitFor(() => expect(lessonButton()).toBeDisabled())
    expect(dayButton()).toBeDisabled()
    expect(within(dialog()).getByText(/поэтому «не был» поставить нельзя/)).toBeInTheDocument()
  })

  it.each<Role>(['ADMIN', 'SUPER_ADMIN'])('%s только смотрит: «н» видна, но не нажимается', async (role) => {
    signIn(role)
    const { container } = await openJournal()
    await waitFor(() => expect(cell(container, 1, PAST).querySelector('.gj-absent')).not.toBeNull())

    fireEvent.click(cell(container, 1, PAST))
    fireEvent.click(cell(container, 0, PAST))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByText(/Чтобы отметить «не был»/)).not.toBeInTheDocument()
    expect(http.post).not.toHaveBeenCalled()
  })

  it('раздел «Посещаемость» выключен — у учителя нет кнопки «не был», оценки ставятся', async () => {
    signIn('TEACHER', ['grades'])
    const { container } = await openJournal()
    fireEvent.click(cell(container, 0, PAST))

    expect(within(dialog()).getByRole('button', { name: /Поставить/ })).toBeInTheDocument()
    expect(lessonButton()).not.toBeInTheDocument()
    expect(dayButton()).not.toBeInTheDocument()
  })
})
