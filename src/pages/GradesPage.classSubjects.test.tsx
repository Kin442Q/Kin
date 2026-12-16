import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const TERM = { id: 't2', name: '2 четверть', type: 'QUARTER', startDate: '2026-11-02', endDate: '2026-12-28' }

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(async () => ({ data: {} })),
  delete: vi.fn(async () => ({ data: {} })),
}))
vi.mock('../api', () => ({ http }))
vi.mock('../api/termsApi', () => ({
  termsApi: { list: async () => [TERM] },
}))
vi.mock('../api/termGradesApi', () => ({
  termGradesApi: { list: async () => ({ scaleMax: 10, items: [] }) },
}))

import { App as AntdApp } from 'antd'
import GradesPage from './GradesPage'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'

const CHEM = { id: 'chem', name: 'Химия', color: '#3B8FBF' }
const MATH = { id: 'math', name: 'Математика', color: '#4FB286' }
const LIT = { id: 'lit', name: 'Литература', color: '#D2615B' }
const ART = { id: 'art', name: 'Рисование', color: '#FFB020' }
const ALL = [CHEM, MATH, LIT, ART]

// Что идёт у каждого класса. 5Б: химия и математика; 6А: литература; 7В: химия; 8Г: ничего.
const BY_CLASS: Record<string, (typeof CHEM)[]> = {
  g5b: [CHEM, MATH],
  g6a: [LIT],
  g7v: [CHEM],
  g8g: [],
}

const CLASS_SELECT = 0
const SUBJECT_SELECT = 1

const subjectSelect = (c: HTMLElement) => c.querySelectorAll('.ant-select')[SUBJECT_SELECT] as HTMLElement
const chosenSubject = (c: HTMLElement) =>
  subjectSelect(c).querySelector('.ant-select-selection-item')?.textContent ?? null

async function pickOption(container: HTMLElement, selectIndex: number, optionText: string) {
  const selects = container.querySelectorAll('.ant-select')
  fireEvent.mouseDown(selects[selectIndex].querySelector('.ant-select-selector') as Element)
  const option = await screen.findByTitle(optionText, undefined, { timeout: 4000 })
  fireEvent.click(option)
}

function openSelect(container: HTMLElement, selectIndex: number) {
  const selects = container.querySelectorAll('.ant-select')
  fireEvent.mouseDown(selects[selectIndex].querySelector('.ant-select-selector') as Element)
}

async function openJournal(role: 'ADMIN' | 'TEACHER' = 'ADMIN') {
  useAuthStore.setState({
    user: { id: 'u1', fullName: 'Пользователь', email: 'u@x.tj', role, kindergartenId: 'k1' } as never,
    token: 'tok',
  })
  const view = render(
    <AntdApp>
      <GradesPage />
    </AntdApp>,
  )
  await waitFor(() => expect(view.container.querySelectorAll('.ant-select').length).toBe(3), { timeout: 4000 })
  return view
}

/** Запросы предметов с groupId — предметы класса, без него — все предметы школы. */
function subjectRequests() {
  return http.get.mock.calls.filter(([url]) => url === '/v1/subjects')
}

describe('Журнал оценок: предметы выбранного класса', () => {
  beforeEach(() => {
    http.get.mockReset()
    http.get.mockImplementation(async (url: string, config?: { params?: { groupId?: string } }) => {
      if (url === '/v1/subjects') {
        const groupId = config?.params?.groupId
        return { data: groupId ? (BY_CLASS[groupId] ?? []) : ALL }
      }
      if (url === '/v1/schedule') return { data: [{ dayOfWeek: 1, subjectId: 'chem' }] }
      if (url === '/v1/grades') return { data: [] }
      return { data: [] }
    })
    useDataStore.setState({
      groups: [
        { id: 'g5b', name: '5Б' },
        { id: 'g6a', name: '6А' },
        { id: 'g7v', name: '7В' },
        { id: 'g8g', name: '8Г' },
      ] as never,
      children: [{ id: 'c1', firstName: 'Нодир', lastName: 'Каримов', groupId: 'g5b' }] as never,
    })
  })

  it('пока класс не выбран, предмет выбрать нельзя', async () => {
    const { container } = await openJournal()
    expect(subjectSelect(container).className).toContain('ant-select-disabled')
    expect(screen.getByText('Сначала выберите класс')).toBeInTheDocument()
  })

  it('после выбора 5Б в списке только его предметы, а не все предметы школы', async () => {
    const { container } = await openJournal()
    await pickOption(container, CLASS_SELECT, '5Б')

    await waitFor(() => expect(subjectRequests().some(([, c]) => c?.params?.groupId === 'g5b')).toBe(true))
    openSelect(container, SUBJECT_SELECT)
    expect(await screen.findByTitle('Химия', undefined, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.getByTitle('Математика')).toBeInTheDocument()
    expect(screen.queryByTitle('Литература')).not.toBeInTheDocument()
    expect(screen.queryByTitle('Рисование')).not.toBeInTheDocument()
  })

  it('смена класса меняет список предметов', async () => {
    const { container } = await openJournal()
    await pickOption(container, CLASS_SELECT, '5Б')
    await waitFor(() => expect(subjectRequests().some(([, c]) => c?.params?.groupId === 'g5b')).toBe(true))

    await pickOption(container, CLASS_SELECT, '6А')
    await waitFor(() => expect(subjectRequests().some(([, c]) => c?.params?.groupId === 'g6a')).toBe(true))
    openSelect(container, SUBJECT_SELECT)
    expect(await screen.findByTitle('Литература', undefined, { timeout: 4000 })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTitle('Математика')).not.toBeInTheDocument())
    expect(screen.queryByTitle('Химия')).not.toBeInTheDocument()
  })

  it('выбранный предмет сбрасывается, если в новом классе его нет', async () => {
    const { container } = await openJournal()
    await pickOption(container, CLASS_SELECT, '5Б')
    await pickOption(container, SUBJECT_SELECT, 'Химия')
    await waitFor(() => expect(chosenSubject(container)).toBe('Химия'))

    await pickOption(container, CLASS_SELECT, '6А') // химии у 6А нет
    await waitFor(() => expect(chosenSubject(container)).toBeNull(), { timeout: 4000 })
    expect(screen.getByText('Осталось выбрать предмет')).toBeInTheDocument()
  })

  it('выбранный предмет остаётся, если он идёт и в новом классе', async () => {
    const { container } = await openJournal()
    await pickOption(container, CLASS_SELECT, '5Б')
    await pickOption(container, SUBJECT_SELECT, 'Химия')
    await waitFor(() => expect(chosenSubject(container)).toBe('Химия'))

    await pickOption(container, CLASS_SELECT, '7В') // химия есть и у 7В
    await waitFor(() => expect(subjectRequests().some(([, c]) => c?.params?.groupId === 'g7v')).toBe(true))
    // даём ответу примениться и убеждаемся, что предмет не сбросился
    await new Promise((r) => setTimeout(r, 150))
    expect(chosenSubject(container)).toBe('Химия')
  })

  it('у класса нет предметов — подсказка вместо пустого списка (директор)', async () => {
    const { container } = await openJournal('ADMIN')
    await pickOption(container, CLASS_SELECT, '8Г')
    expect(
      await screen.findByText(/У этого класса пока нет предметов/, undefined, { timeout: 4000 }),
    ).toBeInTheDocument()
    openSelect(container, SUBJECT_SELECT)
    expect(await screen.findByText('В этом классе нет предметов')).toBeInTheDocument()
  })

  it('у класса нет предметов — подсказка учителю про расписание и директора', async () => {
    // Учителю выданы предметы вообще (список школы не пуст), но в этом классе его предметов нет.
    const { container } = await openJournal('TEACHER')
    await pickOption(container, CLASS_SELECT, '8Г')
    expect(
      await screen.findByText(/В этом классе нет ваших предметов/, undefined, { timeout: 4000 }),
    ).toBeInTheDocument()
  })

  it('ошибка загрузки предметов класса не подменяется списком всех предметов школы', async () => {
    http.get.mockImplementation(async (url: string, config?: { params?: { groupId?: string } }) => {
      if (url === '/v1/subjects') {
        if (config?.params?.groupId) throw { response: { data: { message: 'Класс из другой школы' } } }
        return { data: ALL }
      }
      return { data: [] }
    })
    const { container } = await openJournal()
    await pickOption(container, CLASS_SELECT, '5Б')
    expect(await screen.findByText('Класс из другой школы', undefined, { timeout: 4000 })).toBeInTheDocument()
    openSelect(container, SUBJECT_SELECT)
    await new Promise((r) => setTimeout(r, 100))
    expect(screen.queryByTitle('Рисование')).not.toBeInTheDocument()
    // подсказки «нет предметов» при ошибке нет — класс мог просто не загрузиться
    expect(screen.queryByText(/У этого класса пока нет предметов/)).not.toBeInTheDocument()
  })

  it('быстрая смена классов: поздний ответ прежнего класса не затирает список нового', async () => {
    let releaseSlow: (v: unknown) => void = () => {}
    http.get.mockImplementation(async (url: string, config?: { params?: { groupId?: string } }) => {
      if (url === '/v1/subjects') {
        const groupId = config?.params?.groupId
        if (groupId === 'g5b') return new Promise((resolve) => { releaseSlow = resolve })
        return { data: groupId ? (BY_CLASS[groupId] ?? []) : ALL }
      }
      return { data: [] }
    })
    const { container } = await openJournal()
    await pickOption(container, CLASS_SELECT, '5Б') // ответ придёт позже
    await pickOption(container, CLASS_SELECT, '6А')
    await waitFor(() => expect(subjectRequests().some(([, c]) => c?.params?.groupId === 'g6a')).toBe(true))
    releaseSlow({ data: [CHEM, MATH] }) // запоздавший ответ 5Б
    await new Promise((r) => setTimeout(r, 150))

    openSelect(container, SUBJECT_SELECT)
    expect(await screen.findByTitle('Литература', undefined, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.queryByTitle('Математика')).not.toBeInTheDocument()
  })
})
