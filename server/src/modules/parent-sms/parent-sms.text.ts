/**
 * Текст SMS с доступом родителю. Латиницей и коротко: так он помещается в одно SMS (до 160 знаков,
 * кириллица сократила бы лимит до 70 и разбила бы пароль на части).
 */

const CYR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l',
  м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'sh', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  // таджикские буквы
  ғ: 'gh', ӣ: 'i', қ: 'q', ӯ: 'u', ҳ: 'h', ҷ: 'j',
}

/** «Али» → «Ali». Только латинские буквы и пробелы, не длиннее `max` знаков: имя нужно лишь для опознания. */
export function latinName(name: string, max = 16): string {
  const out = [...name.trim().toLowerCase()]
    .map((ch) => CYR[ch] ?? ch)
    .join('')
    .replace(/[^a-z ]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const cut = out.slice(0, max).trim()
  return cut ? cut[0].toUpperCase() + cut.slice(1) : ''
}

/** «Maktabi man. Login: +992921234567 Parol: k7m2p9qx. Posle vhoda smenite parol.» */
export function parentAccessSms(p: { phone: string; password: string }): string {
  return `Maktabi man. Login: ${p.phone} Parol: ${p.password}. Posle vhoda smenite parol.`
}

/**
 * Ребёнка добавили к уже существующему аккаунту родителя: пароль НЕ меняется и в SMS его нет.
 * «Maktabi man. Dobavlen rebenok: Ali. Login: +992921234567. Parol ne izmenilsya.»
 */
export function parentChildAddedSms(p: { phone: string; childName?: string }): string {
  const who = p.childName ? latinName(p.childName) : ''
  const kid = who ? `Dobavlen rebenok: ${who}.` : 'Dobavlen rebenok.'
  return `Maktabi man. ${kid} Login: ${p.phone}. Parol ne izmenilsya.`
}

/** Вмещается ли текст в одно SMS (латиница, 7 бит). */
export const SMS_ONE_PART_LIMIT = 160
