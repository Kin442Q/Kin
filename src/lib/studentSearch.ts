/**
 * Поиск ученика по ФИО. Копия есть в приложении (mobile/src/lib/studentSearch.ts): правила должны совпадать,
 * это проверяет тест.
 */

// Таджикские буквы и «ё» находятся и с обычной русской клавиатуры: «Каримов» найдёт «Қаримов»
const PLAIN: Record<string, string> = { ӣ: 'и', ӯ: 'у', қ: 'к', ғ: 'г', ҳ: 'х', ҷ: 'ч', ё: 'е' }

const fold = (text: string) => text.toLowerCase().replace(/[ӣӯқғҳҷё]/g, (letter) => PLAIN[letter])

export interface NamedStudent {
  firstName: string
  lastName: string
  middleName?: string | null
}

/** Каждое слово запроса (часть фамилии, имени или отчества) есть в ФИО; порядок слов любой. Пустой запрос — все. */
export function matchesName(student: NamedStudent, query: string): boolean {
  const name = fold(`${student.lastName} ${student.firstName} ${student.middleName ?? ''}`)
  return fold(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => name.includes(word))
}
