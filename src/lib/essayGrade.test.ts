// Итог изложения: среднее двух оценок без округления, на сайте и в приложении одинаково.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { useLangStore } from '../i18n'
import { essayFormula, essayValue, formatGrade } from './essayGrade'

describe('essayGrade', () => {
  it('итог — среднее двух оценок без округления', () => {
    expect(essayValue(6, 7)).toBe(6.5)
    expect(essayValue(7, 7)).toBe(7)
    expect(essayValue(10, 8)).toBe(9)
    expect(essayValue(1, 2)).toBe(1.5)
  })

  it('половина пишется с запятой, в английском — с точкой', () => {
    useLangStore.getState().setLang('ru')
    expect(formatGrade(6.5)).toBe('6,5')
    expect(formatGrade(7)).toBe('7')
    expect(essayFormula(6, 7)).toBe('(6 + 7) ÷ 2 = 6,5')
    expect(essayFormula(7, 7)).toBe('(7 + 7) ÷ 2 = 7')
    useLangStore.getState().setLang('tg')
    expect(formatGrade(6.5)).toBe('6,5')
    useLangStore.getState().setLang('en')
    expect(essayFormula(6, 7)).toBe('(6 + 7) ÷ 2 = 6.5')
    useLangStore.getState().setLang('ru')
  })

  it('в приложении тот же файл, что на сайте', () => {
    expect(readFileSync('mobile/src/lib/essayGrade.ts', 'utf8')).toBe(readFileSync('src/lib/essayGrade.ts', 'utf8'))
  })
})
