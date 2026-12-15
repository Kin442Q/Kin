/**
 * Тексты SMS родителю: по-русски, кириллицей. SMS с кириллицей — это 70 знаков в одной части и по 67 в составной,
 * поэтому тексты короткие: каждый укладывается в две части (до 134 знаков), если имя ребёнка не длиннее 16 знаков.
 */

/** Сколько частей займёт текст с кириллицей: до 70 знаков — одна, дальше по 67 знаков на часть. */
export function smsParts(text: string): number {
  const n = [...text].length
  return n <= 70 ? 1 : Math.ceil(n / 67)
}

/** Самое длинное, что мы позволяем себе отправить: две части. */
export const SMS_MAX_PARTS = 2

/** Имя ребёнка в тексте: без переводов строк и лишних пробелов, не длиннее `max` знаков (имя нужно лишь для опознания). */
export function shortName(name: string, max = 16): string {
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return [...clean].slice(0, max).join('').trim()
}

/** «Мактаби ман. Логин: +992921234567, пароль: k7m2p9qx. После входа смените пароль.» */
export function parentAccessSms(p: { phone: string; password: string }): string {
  return `Мактаби ман. Логин: ${p.phone}, пароль: ${p.password}. После входа смените пароль.`
}

function kidLine(childName?: string): string {
  const who = childName ? shortName(childName) : ''
  return who ? `Ребёнок ${who} добавлен в ваш аккаунт.` : 'Ребёнок добавлен в ваш аккаунт.'
}

/**
 * Ребёнка добавили к уже существующему аккаунту родителя: вместе с добавлением уходит новый пароль.
 * «Мактаби ман. Ребёнок Али добавлен в ваш аккаунт. Логин: +992921234567, пароль: k7m2p9qx. После входа смените пароль.»
 */
export function parentChildAddedWithPasswordSms(p: { phone: string; childName?: string; password: string }): string {
  return `Мактаби ман. ${kidLine(p.childName)} Логин: ${p.phone}, пароль: ${p.password}. После входа смените пароль.`
}
