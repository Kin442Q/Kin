// Поиск ученика по ФИО в журнале: веб и приложение ищут одинаково.
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

import { matchesName } from './studentSearch'

// Копию приложения читаем с диска и переводим сами: у приложения свой tsconfig (expo), на CI его пакеты не ставятся
const compiled = ts.transpileModule(readFileSync('mobile/src/lib/studentSearch.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
})
const mobile = { exports: {} as typeof import('./studentSearch') }
new Function('module', 'exports', compiled.outputText)(mobile, mobile.exports)

const student = { lastName: 'Қодирова', firstName: 'Ширин', middleName: 'Ҷамшедовна' }

describe.each([
  ['веб', matchesName],
  ['приложение', mobile.exports.matchesName],
])('поиск по ФИО: %s', (_name, match) => {
  it.each([
    'Қодирова',
    'ширин',
    'Қодирова Ширин',
    'Ширин Қодирова',
    '  қод   шир ',
    'Ҷамшедовна',
    // с русской клавиатуры, без таджикских букв
    'кодирова',
    'Чамшед',
    '',
    '   ',
  ])('находит по запросу «%s»', (query) => {
    expect(match(student, query)).toBe(true)
  })

  it.each(['Каримова', 'Ширин Каримова', 'Қодировна'])('не находит по запросу «%s»', (query) => {
    expect(match(student, query)).toBe(false)
  })

  it('без отчества и с «ё»', () => {
    expect(match({ lastName: 'Ёров', firstName: 'Фёдор', middleName: null }, 'еров федор')).toBe(true)
    expect(match({ lastName: 'Раҳимӣ', firstName: 'Нигора' }, 'рахими')).toBe(true)
  })
})
