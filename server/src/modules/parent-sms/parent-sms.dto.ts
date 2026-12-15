import { IsIn } from 'class-validator'

export const PARENT_RELATIONS = ['MOTHER', 'FATHER'] as const
export type ParentRelationName = (typeof PARENT_RELATIONS)[number]

/** Кому дать доступ: маме или папе (номер берётся из карточки ученика, а не из запроса). */
export class GiveParentAccessDto {
  @IsIn(PARENT_RELATIONS as unknown as string[])
  relation!: ParentRelationName
}
