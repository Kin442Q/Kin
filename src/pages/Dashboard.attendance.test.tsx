import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import dayjs from 'dayjs'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('../api', () => ({ http }))
vi.mock('@ant-design/charts', () => ({ Area: () => null, Column: () => null, Pie: () => null }))
vi.mock('../components/OnboardingChecklist', () => ({ default: () => null }))

import Dashboard from './Dashboard'
import { useAuthStore } from '../store/authStore'

const signInDirector = (features: string[] = ['attendance']) =>
  useAuthStore.setState({
    user: {
      id: 'u1',
      fullName: 'Тест Директор',
      email: 't@x.tj',
      role: 'SUPER_ADMIN',
      kindergartenId: 'k1',
      features,
    } as never,
    token: 'tok',
  })

const renderPage = () =>
  render(
    <MemoryRouter>
      <Dashboard />
    </MemoryRouter>,
  )

const today = dayjs().format('YYYY-MM-DD')

// Первый рендер главной тяжёлый: на загруженной машине не укладывается в 5 секунд.
describe('Главная директора: посещаемость за сегодня', { timeout: 20000 }, () => {
  beforeEach(() => {
    http.get.mockReset()
    signInDirector()
  })

  it('считает настоящие отметки всех классов за сегодня', async () => {
    http.get.mockResolvedValue({
      data: [
        { groupId: 'g1', date: today, present: 18, total: 20 },
        { groupId: 'g2', date: today, present: 2, total: 5 },
      ],
    })
    renderPage()
    await waitFor(() => expect(screen.getByTestId('dash-attendance')).toHaveTextContent('80%'))
    expect(screen.getByText('Присутствуют 20 из 25 отмеченных')).toBeInTheDocument()
    expect(screen.getByText('Присутствуют сегодня: 20')).toBeInTheDocument()
    expect(http.get).toHaveBeenCalledWith('/v1/attendance/summary', {
      params: { from: today, to: today, groupId: undefined },
    })
  })

  it('никто не отмечен — прочерк и пояснение, никакого придуманного процента', async () => {
    http.get.mockResolvedValue({ data: [] })
    const { container } = renderPage()
    await waitFor(() => expect(screen.getAllByText('Ещё не отмечали').length).toBeGreaterThan(0))
    expect(screen.getByTestId('dash-attendance')).toHaveTextContent('—')
    expect(container.textContent).not.toContain('%')
    expect(screen.queryByText('Присутствуют сегодня: 0')).not.toBeInTheDocument()
  })

  it('сервер не ответил — прочерк и «Не удалось загрузить»', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    http.get.mockRejectedValue(new Error('network'))
    renderPage()
    await waitFor(() => expect(screen.getAllByText('Не удалось загрузить').length).toBeGreaterThan(0))
    expect(screen.getByTestId('dash-attendance')).toHaveTextContent('—')
  })

  it('раздел «Посещаемость» выключен — цифры нет и сервер не спрашиваем', () => {
    signInDirector([])
    renderPage()
    expect(screen.queryByTestId('dash-attendance')).not.toBeInTheDocument()
    expect(http.get).not.toHaveBeenCalled()
  })
})
