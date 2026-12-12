import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, configure } from '@testing-library/react'
import { App as AntdApp } from 'antd'

vi.mock('../api/schoolYearApi', () => ({
  schoolYearApi: { preview: vi.fn(), apply: vi.fn() },
}))

import { schoolYearApi, type TransitionPreview } from '../api/schoolYearApi'
import SchoolYearTransitionModal from './SchoolYearTransitionModal'

// antd-окна в jsdom рисуются небыстро
vi.setConfig({ testTimeout: 30_000 })
configure({ asyncUtilTimeout: 10_000 })

const api = vi.mocked(schoolYearApi)

const stu = (id: string, name: string) => ({ id, name, status: 'ACTIVE' as const })

function makePreview(patch: Partial<TransitionPreview> = {}): TransitionPreview {
  return {
    fingerprint: 'fp1',
    lastGrade: 11,
    createFirstGrade: true,
    alreadyDoneAt: null,
    applyOpen: true,
    classes: [
      { id: 'g1', name: '1А', grade: 1, action: 'PROMOTE', newName: '2А', students: [stu('s1', 'Каримов Али'), stu('s2', 'Раҳимова Зарина')] },
      { id: 'g4', name: '4Б', grade: 4, action: 'PROMOTE', newName: '5Б', students: [stu('s3', 'Назаров Фарход')] },
      { id: 'g11', name: '11А', grade: 11, action: 'GRADUATE', newName: null, students: [stu('s4', 'Юсупов Далер')] },
      { id: 'gk', name: 'Кружок', grade: null, action: 'KEEP', newName: null, students: [stu('s5', 'Кружков Иван')] },
    ],
    newClasses: [{ name: '1А', basedOnGroupId: 'g1', reason: 'FIRST_GRADE' }],
    repeaters: [],
    totals: { promotedClasses: 2, promotedStudents: 3, graduatedClasses: 1, graduatedStudents: 1, keptClasses: 1 },
    ...patch,
  }
}

/** Тот же просмотр, но у класса 1А другое новое название (как ответил бы сервер на правку). */
const withNewName = (id: string, newName: string) => {
  const p = makePreview()
  return makePreview({ classes: p.classes.map((c) => (c.id === id ? { ...c, newName } : c)) })
}

const result = { promotedClasses: 2, graduatedClasses: 1, graduatedStudents: 1, repeatedStudents: 0, createdClasses: [{ id: 'n1', name: '1А' }] }

function renderModal(onDone = vi.fn(), onClose = vi.fn()) {
  render(
    <AntdApp>
      <SchoolYearTransitionModal open onClose={onClose} onDone={onDone} />
    </AntdApp>,
  )
  return { onDone, onClose }
}

const next = () => screen.getByRole('button', { name: 'Далее' })
const word = () => screen.getByLabelText('Слово для подтверждения')
const run = () => screen.getByRole('button', { name: 'Перевести школу' })
/** Поле «Название нового класса» в строке по его текущему значению. */
const nameInput = (value: string) => screen.getByDisplayValue(value)
const rowOf = (el: HTMLElement) => el.closest('tr') as HTMLElement

const base = { lastGrade: 11, createFirstGrade: true, repeatStudentIds: [] as string[], changes: [] as unknown[] }

/** Пункт выпадающего списка по подписи: такие же подписи есть и у выбранных значений в других строках. */
async function pickOption(title: string) {
  const el = await waitFor(() => {
    const found = Array.from(document.querySelectorAll('.ant-select-item-option')).find((e) => e.getAttribute('title') === title)
    if (!found) throw new Error('нет пункта ' + title)
    return found as HTMLElement
  })
  fireEvent.click(el)
}

async function openConfirm() {
  await waitFor(() => expect(next()).toBeEnabled())
  fireEvent.click(next())
  await screen.findByText('Перевод сдвигает все классы школы сразу')
}

describe('SchoolYearTransitionModal — перевод на новый учебный год', () => {
  beforeEach(() => {
    api.preview.mockReset()
    api.apply.mockReset()
    api.preview.mockResolvedValue(makePreview())
  })

  it('две таблицы: сверху прошлый учебный год, снизу — что станет (1А → 2А, 11А выпуск, «Кружок» не меняется)', async () => {
    renderModal()
    expect(await screen.findByText('Перевод на новый учебный год')).toBeInTheDocument()
    await screen.findByDisplayValue('2А')

    // верхняя таблица: какие классы были и сколько в них учеников
    expect(screen.getByText('Прошлый учебный год')).toBeInTheDocument()
    expect(screen.getByText('1А · 2')).toBeInTheDocument()
    expect(screen.getByText('4Б · 1')).toBeInTheDocument()
    expect(screen.getByText('11А · 1')).toBeInTheDocument()
    expect(screen.getByText('Кружок · 1')).toBeInTheDocument()

    // нижняя таблица: новые названия — в полях, которые можно править
    expect(screen.getByText('Новый учебный год')).toBeInTheDocument()
    expect(nameInput('5Б')).toBeInTheDocument()
    expect(screen.getAllByText('Выпуск').length).toBeGreaterThan(0)
    expect(screen.getByText('Новый пустой класс')).toBeInTheDocument()
    expect(screen.getByText('Переходят дальше: 2 кл., 3 уч.')).toBeInTheDocument()
    expect(screen.getByText('Выпускаются: 1 кл., 1 уч.')).toBeInTheDocument()

    // просмотр запрашивается с настройками по умолчанию и ничего не меняет
    expect(api.preview).toHaveBeenCalledWith(base)
    expect(api.apply).not.toHaveBeenCalled()
  })

  it('перевод применяется только после слова «ПЕРЕВЕСТИ»; в запрос уходит отпечаток просмотра и confirm', async () => {
    api.apply.mockResolvedValue(result)
    const { onDone } = renderModal()
    await screen.findByDisplayValue('2А')
    await openConfirm()

    expect(screen.getByText(/Новые названия: 1А → 2А, 4Б → 5Б/)).toBeInTheDocument()
    expect(run()).toBeDisabled()
    fireEvent.click(run())
    expect(api.apply).not.toHaveBeenCalled()

    fireEvent.change(word(), { target: { value: 'перевод' } })
    expect(run()).toBeDisabled()

    fireEvent.change(word(), { target: { value: ' переве сти' } })
    expect(run()).toBeDisabled()

    fireEvent.change(word(), { target: { value: 'ПЕРЕВЕСТИ' } })
    expect(run()).toBeEnabled()
    fireEvent.click(run())

    await waitFor(() => expect(api.apply).toHaveBeenCalledWith({ ...base, fingerprint: 'fp1', confirm: true }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(result))
    expect(await screen.findByText('Школа переведена на новый учебный год')).toBeInTheDocument()
    expect(screen.getByText('Переименовано классов: 2')).toBeInTheDocument()
    expect(screen.getByText(/Создайте четверти нового учебного года/)).toBeInTheDocument()
  })

  it('название нового класса можно поменять: правка уходит на сервер и в перевод', async () => {
    api.apply.mockResolvedValue(result)
    renderModal()
    const input = await screen.findByDisplayValue('2А')

    api.preview.mockResolvedValue(withNewName('g1', '2В'))
    fireEvent.change(input, { target: { value: '2В' } })
    fireEvent.blur(input)

    const change = { groupId: 'g1', action: 'PROMOTE', newName: '2В' }
    await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith({ ...base, changes: [change] }))
    await waitFor(() => expect(next()).toBeEnabled())

    fireEvent.click(next())
    await screen.findByText('Перевод сдвигает все классы школы сразу')
    expect(screen.getByText(/Новые названия: 1А → 2В, 4Б → 5Б/)).toBeInTheDocument()
    fireEvent.change(word(), { target: { value: 'ПЕРЕВЕСТИ' } })
    fireEvent.click(run())
    await waitFor(() => expect(api.apply).toHaveBeenCalledWith(expect.objectContaining({ changes: [change], fingerprint: 'fp1' })))
  })

  it('если ничего не меняли в названии, лишний запрос на сервер не уходит', async () => {
    renderModal()
    const input = await screen.findByDisplayValue('2А')
    const calls = api.preview.mock.calls.length
    fireEvent.change(input, { target: { value: '2Б' } })
    fireEvent.change(input, { target: { value: '2А' } })
    fireEvent.blur(input)
    expect(api.preview.mock.calls.length).toBe(calls)
  })

  it('для класса можно выбрать «Выпуск»: уходит правка с действием, название не нужно', async () => {
    renderModal()
    await screen.findByDisplayValue('5Б')

    api.preview.mockResolvedValue(
      makePreview({
        classes: makePreview().classes.map((c) => (c.id === 'g4' ? { ...c, action: 'GRADUATE' as const, newName: null } : c)),
        totals: { promotedClasses: 1, promotedStudents: 2, graduatedClasses: 2, graduatedStudents: 2, keptClasses: 1 },
      }),
    )
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Что делаем с классом 4Б' }))
    await pickOption('Выпуск')

    await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith({ ...base, changes: [{ groupId: 'g4', action: 'GRADUATE' }] }))
    expect(await screen.findByText('Выпускаются: 2 кл., 2 уч.')).toBeInTheDocument()
    // у выпускаемого класса поля с названием больше нет
    expect(screen.queryByDisplayValue('5Б')).not.toBeInTheDocument()
  })

  it('два класса с одним названием: поле подсвечено, сервер отказал — «Далее» выключено, исправили — снова включено', async () => {
    renderModal()
    const input = await screen.findByDisplayValue('2А')

    // «5Б» уже получит бывший 4Б
    fireEvent.change(input, { target: { value: '5Б' } })
    expect(input).toHaveClass('ant-input-status-error')

    api.preview.mockRejectedValueOnce({
      response: { status: 400, data: { message: 'Два класса получат одинаковое название. Измените название одного из них' } },
    })
    fireEvent.blur(input)
    expect(await screen.findByText(/Два класса получат одинаковое название/)).toBeInTheDocument()
    expect(next()).toBeDisabled()
    // таблица на месте, то, что напечатано, не пропало
    expect(screen.getByText('Прошлый учебный год')).toBeInTheDocument()
    expect(input).toHaveValue('5Б')

    api.preview.mockResolvedValue(withNewName('g1', '2Г'))
    fireEvent.change(input, { target: { value: '2Г' } })
    fireEvent.blur(input)
    await waitFor(() => expect(screen.queryByText(/Два класса получат одинаковое название/)).not.toBeInTheDocument())
    await waitFor(() => expect(next()).toBeEnabled())
  })

  it('«Сбросить правки» возвращает предложение системы', async () => {
    renderModal()
    const input = await screen.findByDisplayValue('2А')
    expect(screen.queryByRole('button', { name: 'Сбросить правки' })).not.toBeInTheDocument()

    api.preview.mockResolvedValue(withNewName('g1', '2В'))
    fireEvent.change(input, { target: { value: '2В' } })
    fireEvent.blur(input)
    const reset = await screen.findByText('Сбросить правки')

    api.preview.mockResolvedValue(makePreview())
    fireEvent.click(reset)
    await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith(base))
    expect(await screen.findByDisplayValue('2А')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Сбросить правки')).not.toBeInTheDocument())
  })

  it('можно отметить ученика, который остаётся на второй год: просмотр пересчитывается и отметка уходит в запрос', async () => {
    api.apply.mockResolvedValue({ ...result, repeatedStudents: 1 })
    renderModal()
    const input = await screen.findByDisplayValue('5Б')

    // раскрываем строку 4Б → 5Б и отмечаем ученика
    fireEvent.click(rowOf(input).querySelector('.ant-table-row-expand-icon') as HTMLElement)
    fireEvent.click(await screen.findByLabelText('Назаров Фарход'))
    await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith({ ...base, repeatStudentIds: ['s3'] }))
    expect(await screen.findByText('Остаются на второй год: 1')).toBeInTheDocument()

    await openConfirm()
    expect(screen.getByText('Остаются на второй год: 1')).toBeInTheDocument()
    fireEvent.change(word(), { target: { value: 'ПЕРЕВЕСТИ' } })
    fireEvent.click(run())
    await waitFor(() => expect(api.apply).toHaveBeenCalledWith(expect.objectContaining({ repeatStudentIds: ['s3'] })))
  })

  it('если класс решили не менять, отметки «на второй год» у его учеников снимаются', async () => {
    renderModal()
    const input = await screen.findByDisplayValue('5Б')
    fireEvent.click(rowOf(input).querySelector('.ant-table-row-expand-icon') as HTMLElement)
    fireEvent.click(await screen.findByLabelText('Назаров Фарход'))
    await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith({ ...base, repeatStudentIds: ['s3'] }))

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Что делаем с классом 4Б' }))
    await pickOption('Не меняется')
    await waitFor(() =>
      expect(api.preview).toHaveBeenLastCalledWith({ ...base, repeatStudentIds: [], changes: [{ groupId: 'g4', action: 'KEEP' }] }),
    )
  })

  it('у класса без номера («Кружок») раскрывать и отмечать нечего', async () => {
    renderModal()
    await screen.findByDisplayValue('2А')
    const row = screen.getAllByText('Кружок').map((el) => el.closest('tr')).find(Boolean) as HTMLElement
    expect(row.querySelector('.ant-table-row-expand-icon-collapsed')).toBeNull()
    expect(screen.queryByLabelText('Кружков Иван')).not.toBeInTheDocument()
  })

  it('смена последнего класса и галочки «первоклассники» заново запрашивает просмотр', async () => {
    renderModal()
    await screen.findByDisplayValue('2А')

    fireEvent.click(screen.getByLabelText('Создать пустые классы для новых первоклассников'))
    await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith({ ...base, createFirstGrade: false }))

    const select = screen.getByRole('combobox', { name: 'Последний класс школы' })
    fireEvent.mouseDown(select)
    const option = await screen.findByTitle('9 класс')
    fireEvent.click(option)
    await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith({ ...base, createFirstGrade: false, lastGrade: 9 }))
  })

  it('если перевод уже делали недавно, «Далее» включается только после отдельного подтверждения', async () => {
    api.preview.mockResolvedValue(makePreview({ alreadyDoneAt: '2026-09-01T08:00:00.000Z' }))
    api.apply.mockResolvedValue(result)
    renderModal()
    expect(await screen.findByText(/Перевод уже выполнялся 01\.09\.2026/)).toBeInTheDocument()
    expect(next()).toBeDisabled()

    fireEvent.click(screen.getByLabelText('Мне нужен повторный перевод'))
    expect(next()).toBeEnabled()
    fireEvent.click(next())
    await screen.findByText('Перевод сдвигает все классы школы сразу')
    fireEvent.change(word(), { target: { value: 'ПЕРЕВЕСТИ' } })
    fireEvent.click(run())
    await waitFor(() => expect(api.apply).toHaveBeenCalledWith(expect.objectContaining({ acknowledgeRepeat: true })))
  })

  it('не сезон (не 15 августа – 30 сентября): таблицы видны, но «Далее» выключено и объяснено почему', async () => {
    api.preview.mockResolvedValue(makePreview({ applyOpen: false }))
    renderModal()
    expect(await screen.findByText(/Перевод доступен с 15 августа по 30 сентября/)).toBeInTheDocument()
    await screen.findByDisplayValue('2А')
    expect(next()).toBeDisabled()
    expect(api.apply).not.toHaveBeenCalled()
  })

  it('если сервер всё же отказал из-за сезона, показывает причину', async () => {
    api.apply.mockRejectedValueOnce({
      response: { data: { message: 'Перевод на новый учебный год доступен только с 15 августа по 30 сентября', code: 'OUT_OF_SEASON' } },
    })
    renderModal()
    await screen.findByDisplayValue('2А')
    await openConfirm()
    fireEvent.change(word(), { target: { value: 'ПЕРЕВЕСТИ' } })
    fireEvent.click(run())
    expect(await screen.findByText(/доступен только с 15 августа по 30 сентября/)).toBeInTheDocument()
    expect(screen.queryByText('Школа переведена на новый учебный год')).not.toBeInTheDocument()
  })

  it('если классы изменились с момента просмотра, показывает причину и даёт обновить просмотр', async () => {
    api.apply.mockRejectedValueOnce({
      response: { data: { message: 'Состав классов изменился с момента просмотра. Обновите просмотр и проверьте перевод ещё раз.', code: 'STALE_PREVIEW' } },
    })
    renderModal()
    await screen.findByDisplayValue('2А')
    await openConfirm()
    fireEvent.change(word(), { target: { value: 'ПЕРЕВЕСТИ' } })
    fireEvent.click(run())

    expect(await screen.findByText(/Состав классов изменился/)).toBeInTheDocument()
    // перевод не выполнен: окно «Перевод выполнен» не показано
    expect(screen.queryByText('Школа переведена на новый учебный год')).not.toBeInTheDocument()

    api.preview.mockResolvedValue(makePreview({ fingerprint: 'fp2' }))
    const calls = api.preview.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Обновить просмотр' }))
    await waitFor(() => expect(api.preview.mock.calls.length).toBe(calls + 1))
    expect(await screen.findByText('Далее')).toBeInTheDocument()
    expect(screen.queryByText(/Состав классов изменился/)).not.toBeInTheDocument()
  })

  it('если нет ни одного класса с номером параллели, переводить нечего: «Далее» выключено', async () => {
    api.preview.mockResolvedValue(
      makePreview({
        classes: [{ id: 'gk', name: 'Кружок', grade: null, action: 'KEEP', newName: null, students: [] }],
        newClasses: [],
        totals: { promotedClasses: 0, promotedStudents: 0, graduatedClasses: 0, graduatedStudents: 0, keptClasses: 1 },
      }),
    )
    renderModal()
    expect(await screen.findByText(/переводить нечего/)).toBeInTheDocument()
    expect(next()).toBeDisabled()
  })

  it('просмотр не загрузился — показывает причину, перевод недоступен', async () => {
    api.preview.mockRejectedValue({ response: { status: 403, data: { message: 'Перевести школу на новый год может только администратор' } } })
    renderModal()
    expect(await screen.findByText(/может только администратор/)).toBeInTheDocument()
    expect(next()).toBeDisabled()
  })

  it('отмена закрывает окно и ничего не переводит', async () => {
    const { onClose } = renderModal()
    await screen.findByDisplayValue('2А')
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(onClose).toHaveBeenCalled()
    expect(api.apply).not.toHaveBeenCalled()
  })
})
