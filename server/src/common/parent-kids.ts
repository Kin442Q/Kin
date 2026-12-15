import type { Prisma } from '@prisma/client'

/**
 * Дети родительского аккаунта.
 *
 * Один аккаунт на номер телефона держит всех детей этого номера. Первый ребёнок — User.childId (его обратная сторона
 * Student.parents), второй, третий… — User.extraKids (обратная сторона Student.extraParents). Везде, где сервер ищет
 * «детей этого родителя», учитываются все три пути: так работают и старые аккаунты (только childId), и новые.
 */
export function kidsOfParent(user: { sub: string; childId?: string | null }): Prisma.StudentWhereInput[] {
  return [
    { id: user.childId ?? '__none__' },
    { parents: { some: { id: user.sub } } },
    { extraParents: { some: { id: user.sub } } },
  ]
}
