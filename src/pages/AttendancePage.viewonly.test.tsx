import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(async () => ({ data: {} })),
  patch: vi.fn(async () => ({ data: {} })),
  delete: vi.fn(async () => ({ data: {} })),
}))
vi.mock('../api', () => ({ http }))

import { App as AntdApp } from 'antd'
import AttendancePage from './AttendancePage'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'
import type { Role } from '../types'

const signIn = (role: Role, kindergartenId: string | null = 'k1') =>
  useAuthStore.setState({
    user: { id: 'u1', fullName: 'Тест', email: 't@x.tj', role, kindergartenId } as never,
    token: 'tok',
  })

const renderPage = () =>
  render(
    <AntdApp>
      <AttendancePage />
    </AntdApp>,
  )

const NOTICE = 'Посещаемость открыта только для просмотра'

/** Строка таблицы с учеником. */
const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr') as HTMLElement

/** Две параллели по одному классу: выбор параллели сразу открывает класс. */
const openClass = (grade: string) => fireEvent.click(screen.getByRole('button', { name: grade }))

describe('Посещаемость', () => {
  beforeEach(() => {
    http.post.mockClear()
    http.get.mockReset()
    http.get.mockImplementation(async (_url: string, config: { params: { groupId: string } }) => ({
      data:
        config.params.groupId === 'g1'
          ? [{ id: 'a1', studentId: 's1', groupId: 'g1', date: '', status: 'ABSENT', note: null }]
          : [{ id: 'a2', studentId: 's3', groupId: 'g2', date: '', status: 'SICK', note: null }],
    }))
    useDataStore.setState({
      groups: [
        { id: 'g1', name: '1А', color: '#000' },
        { id: 'g2', name: '2А', color: '#000' },
      ] as never,
      children: [
        { id: 's1', firstName: 'Орзу', lastName: 'Абдумамад', groupId: 'g1' },
        { id: 's2', firstName: 'Амина', lastName: 'Саидова', groupId: 'g1' },
        { id: 's3', firstName: 'Нуқра', lastName: 'Раҳимова', groupId: 'g2' },
      ] as never,
    })
  })

  describe('директор школы только смотрит', () => {
    beforeEach(() => signIn('SUPER_ADMIN'))

    it('видит пояснение; кнопки массовой отметки и переключателей нет', async () => {
      const { container } = renderPage()
      openClass('1')
      await rowOf('Абдумамад Орзу')

      expect(screen.getByText(NOTICE)).toBeInTheDocument()
      expect(screen.getByText('Посещаемость отмечает учитель.')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Все присутствуют/ })).not.toBeInTheDocument()
      expect(container.querySelector('.ant-segmented')).toBeNull()
      expect(screen.queryAllByRole('radio')).toHaveLength(0)
    })

    it('показывает отметки как есть: без отметки — «Не отмечено», а не «Присутствует»', async () => {
      renderPage()
      openClass('1')

      const absent = await rowOf('Абдумамад Орзу')
      expect(await within(absent).findByText('Отсутствует')).toBeInTheDocument()
      const unmarked = await rowOf('Саидова Амина')
      expect(within(unmarked).getByText('Не отмечено')).toBeInTheDocument()
      expect(within(unmarked).queryByText('Присутствует')).not.toBeInTheDocument()
      expect(screen.getByText('Не отмечено: 1')).toBeInTheDocument()
    })

    it('клик по статусу ничего не записывает', async () => {
      renderPage()
      openClass('1')
      const row = await rowOf('Абдумамад Орзу')

      fireEvent.click(await within(row).findByText('Отсутствует'))

      expect(http.post).not.toHaveBeenCalled()
    })

    it('просмотр по классам и датам остаётся', async () => {
      const { container } = renderPage()
      openClass('1')
      await rowOf('Абдумамад Орзу')
      expect(container.querySelector('.ant-picker input')).not.toBeNull()

      openClass('2')
      const other = await rowOf('Раҳимова Нуқра')
      expect(await within(other).findByText('Болеет')).toBeInTheDocument()
      expect(http.get).toHaveBeenLastCalledWith('/v1/attendance', {
        params: { date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), groupId: 'g2' },
      })
    })
  })

  describe.each<[string, Role, string | null]>([
    ['учитель', 'TEACHER', 'k1'],
    ['администратор школы', 'admin', 'k1'],
    ['владелец платформы', 'SUPER_ADMIN', null],
  ])('%s отмечает как раньше', (_who, role, kindergartenId) => {
    beforeEach(() => signIn(role, kindergartenId))

    it('есть переключатели и массовая отметка, пояснения нет', async () => {
      renderPage()
      openClass('1')
      const row = await rowOf('Саидова Амина')

      expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Все присутствуют/ })).toBeEnabled()
      expect(within(row).getAllByRole('radio')).toHaveLength(4)
      expect(screen.queryByText('Не отмечено')).not.toBeInTheDocument()
    })

    it('нажатие на статус отправляет отметку', async () => {
      renderPage()
      openClass('1')
      const row = await rowOf('Саидова Амина')

      fireEvent.click(within(row).getAllByRole('radio')[1])

      await waitFor(() =>
        expect(http.post).toHaveBeenCalledWith('/v1/attendance/mark', {
          studentId: 's2',
          date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          status: 'ABSENT',
        }),
      )
    })
  })
})
