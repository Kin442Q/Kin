import {
  PlanError,
  buildPlan,
  fingerprintOf,
  nextClassName,
  parseGradeName,
  shiftGradeLabel,
  type PlanGroup,
  type PlanStudent,
} from './school-year.plan'

let n = 0
const student = (lastName: string, status: PlanStudent['status'] = 'ACTIVE'): PlanStudent => ({
  id: `s${++n}`,
  firstName: 'Али',
  lastName,
  middleName: null,
  status,
})
const group = (id: string, name: string, students: PlanStudent[] = []): PlanGroup => ({
  id,
  name,
  gradeNumber: null,
  gradeLabel: null,
  students,
})
const opts = { lastGrade: 11, createFirstGrade: true, repeatStudentIds: [] as string[] }

describe('parseGradeName / nextClassName — название класса', () => {
  it.each([
    ['1А', 1, 'А'],
    ['5 Б', 5, ' Б'],
    ['11В', 11, 'В'],
    ['  7а ', 7, 'а'],
    ['9', 9, ''],
    ['10-А', 10, '-А'],
  ])('«%s» — параллель %i, остаток «%s»', (name, grade, rest) => {
    expect(parseGradeName(name)).toEqual({ grade, rest })
  })

  it.each(['Кружок', 'Подготовишки', '2025 год', '', 'А1'])('«%s» — без номера параллели', (name) => {
    expect(parseGradeName(name)).toBeNull()
    expect(nextClassName(name)).toBeNull()
  })

  it.each([
    ['1А', '2А'],
    ['5 Б', '6 Б'],
    ['9', '10'],
    ['10-А', '11-А'],
    ['7а', '8а'],
  ])('«%s» → «%s»: цифра растёт, остальное как было', (from, to) => {
    expect(nextClassName(from)).toBe(to)
  })

  it('gradeLabel сдвигается так же, пустой остаётся пустым', () => {
    expect(shiftGradeLabel('5А')).toBe('6А')
    expect(shiftGradeLabel(null)).toBeNull()
  })
})

describe('buildPlan — что станет с классами', () => {
  it('1А→2А, 5Б→6Б, 11А выпускается, «Кружок» не меняется', () => {
    const plan = buildPlan(
      [group('g1', '1А', [student('A')]), group('g5', '5Б'), group('g11', '11А', [student('B'), student('C')]), group('gk', 'Кружок')],
      opts,
    )
    const by = Object.fromEntries(plan.classes.map((c) => [c.name, c]))
    expect(by['1А']).toMatchObject({ action: 'PROMOTE', newName: '2А' })
    expect(by['5Б']).toMatchObject({ action: 'PROMOTE', newName: '6Б' })
    expect(by['11А']).toMatchObject({ action: 'GRADUATE', newName: null })
    expect(by['Кружок']).toMatchObject({ action: 'KEEP', newName: null })
    expect(plan.graduatingGroupIds).toEqual(['g11'])
  })

  it('последняя параллель настраивается: у девятилетней школы выпускается 9 класс', () => {
    const plan = buildPlan([group('a', '8А'), group('b', '9А'), group('c', '10А')], { ...opts, lastGrade: 9 })
    const act = (name: string) => plan.classes.find((c) => c.name === name)!.action
    expect(act('8А')).toBe('PROMOTE')
    expect(act('9А')).toBe('GRADUATE')
    expect(act('10А')).toBe('KEEP') // выше последней параллели — не трогаем
  })

  it('для каждого первого класса создаётся пустой класс с тем же названием', () => {
    const plan = buildPlan([group('a', '1А'), group('b', '1Б'), group('c', '2А')], opts)
    expect(plan.newClasses).toEqual([
      { name: '1А', basedOnGroupId: 'a', reason: 'FIRST_GRADE' },
      { name: '1Б', basedOnGroupId: 'b', reason: 'FIRST_GRADE' },
    ])
  })

  it('без галочки «создать первые классы» новых классов нет', () => {
    const plan = buildPlan([group('a', '1А')], { ...opts, createFirstGrade: false })
    expect(plan.newClasses).toEqual([])
  })

  it('выпущенные и отчисленные ученики в просмотр не попадают', () => {
    const plan = buildPlan([group('a', '3А', [student('A'), student('B', 'ARCHIVED'), student('C', 'ON_HOLD')])], opts)
    expect(plan.classes[0].students.map((s) => s.status)).toEqual(['ACTIVE', 'ON_HOLD'])
  })

  it('без переименований цепочка не ломается: после сдвига названия не повторяются', () => {
    const plan = buildPlan([group('a', '1А'), group('b', '2А'), group('c', '3А'), group('d', '11А')], opts)
    const names = plan.classes.filter((c) => c.newName).map((c) => c.newName)
    expect(names).toEqual(['2А', '3А', '4А'])
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('buildPlan — оставленные на второй год', () => {
  it('ученик 5Б попадает в класс, который после сдвига стал «5Б» (бывший 4Б)', () => {
    const rep = student('Второгодник')
    const plan = buildPlan([group('g4', '4Б'), group('g5', '5Б', [rep])], { ...opts, repeatStudentIds: [rep.id] })
    expect(plan.repeaters).toEqual([{ studentId: rep.id, fromGroupId: 'g5', toGroupId: 'g4', toName: '5Б' }])
    expect(plan.newClasses).toEqual([])
  })

  it('если подходящего класса нет, создаётся пустой с прежним названием', () => {
    const rep = student('Второгодник')
    const plan = buildPlan([group('g5', '5Б', [rep])], { ...opts, repeatStudentIds: [rep.id] })
    expect(plan.repeaters).toEqual([{ studentId: rep.id, fromGroupId: 'g5', toGroupId: null, toName: '5Б' }])
    expect(plan.newClasses).toEqual([{ name: '5Б', basedOnGroupId: 'g5', reason: 'REPEAT' }])
  })

  it('второгодник первого класса уходит в новый «1А», а не в отдельный дубль', () => {
    const rep = student('Второгодник')
    const plan = buildPlan([group('g1', '1А', [rep])], { ...opts, repeatStudentIds: [rep.id] })
    expect(plan.newClasses).toHaveLength(1)
    expect(plan.newClasses[0]).toMatchObject({ name: '1А', reason: 'FIRST_GRADE' })
    expect(plan.repeaters[0]).toMatchObject({ toGroupId: null, toName: '1А' })
  })

  it('второгодник выпускного класса остаётся в 11 (в бывшем 10)', () => {
    const rep = student('Второгодник')
    const plan = buildPlan([group('g10', '10А'), group('g11', '11А', [rep])], { ...opts, repeatStudentIds: [rep.id] })
    expect(plan.repeaters[0]).toMatchObject({ fromGroupId: 'g11', toGroupId: 'g10', toName: '11А' })
  })

  it('один и тот же ученик, названный дважды, считается один раз', () => {
    const rep = student('Второгодник')
    const plan = buildPlan([group('g4', '4Б'), group('g5', '5Б', [rep])], { ...opts, repeatStudentIds: [rep.id, rep.id] })
    expect(plan.repeaters).toHaveLength(1)
  })

  it('чужого или несуществующего ученика оставить нельзя', () => {
    expect(() => buildPlan([group('g5', '5Б')], { ...opts, repeatStudentIds: ['nobody'] })).toThrow(PlanError)
  })

  it('ученика из класса без номера («Кружок») оставлять на второй год не нужно', () => {
    const k = student('Кружковец')
    expect(() => buildPlan([group('gk', 'Кружок', [k])], { ...opts, repeatStudentIds: [k.id] })).toThrow(PlanError)
  })
})

describe('fingerprintOf — отпечаток состава классов', () => {
  const base = () => [group('a', '1А', [student('A')]), group('b', '2А', [student('B')])]

  it('не зависит от порядка классов и учеников', () => {
    const g = base()
    expect(fingerprintOf(g)).toBe(fingerprintOf([...g].reverse()))
  })

  it('меняется, если ученика добавили, перевели, переименовали класс или изменили статус', () => {
    const g = base()
    const before = fingerprintOf(g)
    expect(fingerprintOf([...g, group('c', '3А')])).not.toBe(before)
    expect(fingerprintOf([{ ...g[0], name: '1Б' }, g[1]])).not.toBe(before)
    expect(fingerprintOf([{ ...g[0], students: [...g[0].students, student('New')] }, g[1]])).not.toBe(before)
    expect(fingerprintOf([{ ...g[0], students: [{ ...g[0].students[0], status: 'ON_HOLD' }] }, g[1]])).not.toBe(before)
  })

  it('не реагирует на уже выпущенных', () => {
    const g = base()
    const before = fingerprintOf(g)
    expect(fingerprintOf([{ ...g[0], students: [...g[0].students, student('Old', 'ARCHIVED')] }, g[1]])).toBe(before)
  })
})

describe('buildPlan — ручные правки директора (changes)', () => {
  const school = () => [
    group('g1a', '1А', [student('Один')]),
    group('g1b', '1Б', [student('Два')]),
    group('g4b', '4Б', [student('Три')]),
    group('g11a', '11А', [student('Четыре')]),
    group('gk', 'Кружок', [student('Пять')]),
  ]
  const byId = (p: ReturnType<typeof buildPlan>) => Object.fromEntries(p.classes.map((c) => [c.id, c]))

  it('другое название: «1Б» → «2В» вместо «2Б»; остальные без изменений', () => {
    const p = buildPlan(school(), { ...opts, changes: [{ groupId: 'g1b', action: 'PROMOTE', newName: ' 2В ' }] })
    expect(byId(p).g1b).toMatchObject({ action: 'PROMOTE', newName: '2В' })
    expect(byId(p).g1a.newName).toBe('2А')
    // освободившееся «1Б» всё равно получит пустой класс для первоклассников
    expect(p.newClasses.map((n) => n.name).sort()).toEqual(['1А', '1Б'])
  })

  it('пустое название в правке — берём следующий по порядку', () => {
    const p = buildPlan(school(), { ...opts, changes: [{ groupId: 'g4b', action: 'PROMOTE', newName: '  ' }] })
    expect(byId(p).g4b.newName).toBe('5Б')
  })

  it('класс без номера можно перевести, если дать название: «Кружок» → «Кружок 2»', () => {
    const p = buildPlan(school(), { ...opts, changes: [{ groupId: 'gk', action: 'PROMOTE', newName: 'Кружок 2' }] })
    expect(byId(p).gk).toMatchObject({ action: 'PROMOTE', newName: 'Кружок 2' })
  })

  it('«Кружок» без названия перевести нельзя — нечего подставить', () => {
    expect(() => buildPlan(school(), { ...opts, changes: [{ groupId: 'gk', action: 'PROMOTE' }] })).toThrow('Название класса не может быть пустым')
  })

  it('«выпуск» для 4Б и «не меняется» для 1Б', () => {
    const p = buildPlan(school(), {
      ...opts,
      changes: [{ groupId: 'g4b', action: 'GRADUATE' }, { groupId: 'g1b', action: 'KEEP' }],
    })
    expect(byId(p).g4b).toMatchObject({ action: 'GRADUATE', newName: null })
    expect(byId(p).g1b).toMatchObject({ action: 'KEEP', newName: null })
    expect(p.graduatingGroupIds.sort()).toEqual(['g11a', 'g4b'])
    // «1Б» остался за своим классом, второго «1Б» создавать нельзя
    expect(p.newClasses.map((n) => n.name)).toEqual(['1А'])
  })

  it('11А можно не выпускать: «не меняется»', () => {
    const p = buildPlan(school(), { ...opts, changes: [{ groupId: 'g11a', action: 'KEEP' }] })
    expect(p.graduatingGroupIds).toEqual([])
  })

  it('два класса с одним названием — отказ, а сам просмотр без правок проходит', () => {
    expect(() => buildPlan(school(), opts)).not.toThrow()
    expect(() => buildPlan(school(), { ...opts, changes: [{ groupId: 'g1b', action: 'PROMOTE', newName: '2А' }] })).toThrow(PlanError)
    expect(() => buildPlan(school(), { ...opts, changes: [{ groupId: 'g1b', action: 'PROMOTE', newName: '2а' }] })).toThrow('Два класса получат одинаковое название')
  })

  it('новое название не должно совпасть с классом, который остаётся как есть', () => {
    expect(() => buildPlan(school(), { ...opts, changes: [{ groupId: 'g1a', action: 'PROMOTE', newName: 'Кружок' }] })).toThrow('Два класса получат одинаковое название')
  })

  it('старые дубли среди «не меняется» перевод не блокируют', () => {
    const g = [group('k1', 'Кружок'), group('k2', 'Кружок'), group('g1a', '1А')]
    expect(() => buildPlan(g, opts)).not.toThrow()
  })

  it('слишком длинное название — отказ', () => {
    expect(() => buildPlan(school(), { ...opts, changes: [{ groupId: 'g1a', action: 'PROMOTE', newName: 'А'.repeat(51) }] })).toThrow('Название класса слишком длинное')
  })

  it('класс не из этой школы — отказ', () => {
    expect(() => buildPlan(school(), { ...opts, changes: [{ groupId: 'чужой', action: 'GRADUATE' }] })).toThrow('Класс из списка изменений не найден в школе')
  })

  it('второгодник идёт в класс, который получил его прежнее название, даже если оно своё', () => {
    const g = school()
    const repeater = g[2].students[0].id // 4Б
    // 1А стал «4Б» по решению директора, а прежний 4Б — «5Б»: ученик 4Б остаётся в «4Б»-новом
    const p = buildPlan(g, {
      ...opts,
      repeatStudentIds: [repeater],
      changes: [{ groupId: 'g1a', action: 'PROMOTE', newName: '4Б' }],
    })
    expect(p.repeaters).toEqual([{ studentId: repeater, fromGroupId: 'g4b', toGroupId: 'g1a', toName: '4Б' }])
  })
})
