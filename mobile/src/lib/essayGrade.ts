import { uiLanguage, uiText } from '../i18n/uiText'

/**
 * Изложение: две оценки, итог — их среднее без округления (6 и 7 → 6,5).
 * Итог при сохранении считает сервер; здесь тот же расчёт, чтобы учитель видел его заранее.
 */
export function essayValue(first: number, second: number): number {
  return (first + second) / 2
}

/** Балл на экране: «6,5», в английском — «6.5». */
export function formatGrade(value: number): string {
  const text = String(value)
  return uiLanguage() === 'en' ? text : text.replace('.', ',')
}

/** «(6 + 7) ÷ 2 = 6,5» */
export function essayFormula(first: number, second: number): string {
  return `(${first} + ${second}) ÷ 2 = ${formatGrade(essayValue(first, second))}`
}

export function isEssay(grade: { essayParts?: number[] | null }): boolean {
  return grade.essayParts?.length === 2
}

/** Подпись оценки за изложение: из чего получился итог. */
export function essayCaption(grade: { essayParts?: number[] | null }): string {
  return uiText("Изложение: {0} и {1}", grade.essayParts?.[0], grade.essayParts?.[1])
}
