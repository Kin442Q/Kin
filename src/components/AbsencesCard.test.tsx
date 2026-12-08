import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import dayjs from 'dayjs'

import AbsencesCard from './AbsencesCard'
import { schoolYearStart } from '../lib/schoolYear'

describe('Пропуски ученика и родителя', () => {
  it('показывает пропуски свежими сверху и считает их по видам; «присутствовал» не показывает', () => {
    render(
      <AbsencesCard
        items={[
          { date: '2026-11-02T00:00:00.000Z', status: 'ABSENT' },
          { date: '2026-11-03T00:00:00.000Z', status: 'PRESENT' },
          { date: '2026-11-12T00:00:00.000Z', status: 'ABSENT' },
          { date: '2026-11-09T00:00:00.000Z', status: 'SICK' },
        ]}
      />,
    )

    expect(screen.getAllByTestId('absence-row').map((r) => r.textContent)).toEqual([
      '12.11.2026Отсутствовал',
      '09.11.2026Болел',
      '02.11.2026Отсутствовал',
    ])
    expect(screen.getByText('Отсутствовал: 2')).toBeInTheDocument()
    expect(screen.getByText('Болел: 1')).toBeInTheDocument()
    expect(screen.queryByText(/Уважительная причина/)).not.toBeInTheDocument()
  })

  it('пропущенный урок — с названием предмета и своим счётчиком, не как пропущенный день', () => {
    render(
      <AbsencesCard
        items={[
          { date: '2026-12-02T00:00:00.000Z', status: 'ABSENT' },
          { date: '2026-12-08T00:00:00.000Z', status: 'ABSENT', subject: 'Математика' },
          { date: '2026-12-08T00:00:00.000Z', status: 'ABSENT', subject: 'Физика' },
        ]}
      />,
    )

    expect(screen.getAllByTestId('absence-row').map((r) => r.textContent)).toEqual([
      '08.12.2026Урок: Математика',
      '08.12.2026Урок: Физика',
      '02.12.2026Отсутствовал',
    ])
    expect(screen.getByText('Отсутствовал: 1')).toBeInTheDocument()
    expect(screen.getByText('Пропущено уроков: 2')).toBeInTheDocument()
  })

  it.each([
    ['данных нет', null],
    ['пропусков нет', [{ date: '2026-11-03', status: 'PRESENT' as const }]],
  ])('%s — ничего не рисует', (_name, items) => {
    const { container } = render(<AbsencesCard items={items} />)
    expect(container).toBeEmptyDOMElement()
  })

  it.each([
    ['2026-08-31', '2025-09-01'],
    ['2026-09-01', '2026-09-01'],
    ['2027-02-15', '2026-09-01'],
  ])('учебный год на %s начинается %s', (today, start) => {
    expect(schoolYearStart(dayjs(today))).toBe(start)
  })
})
