import { ApiProperty } from '@nestjs/swagger'
import { Transform, Type } from 'class-transformer'
import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator'

import { MAX_CLASS_NAME, MAX_GRADE, MIN_GRADE, type ClassAction } from './school-year.plan'

/**
 * Глобальный ValidationPipe включает enableImplicitConversion: любая непустая строка («false», «maybe»)
 * превратилась бы в true. Для опасного действия берём значение из тела как есть: только настоящий JSON-булев.
 */
const Strict = () => Transform(({ obj, key }) => obj[key])

/** Ручная правка одного класса: другое название, «выпуск» или «не меняется». */
export class ClassChangeDto {
  @ApiProperty()
  @IsString()
  groupId!: string

  @ApiProperty({ enum: ['PROMOTE', 'GRADUATE', 'KEEP'] })
  @IsIn(['PROMOTE', 'GRADUATE', 'KEEP'])
  action!: ClassAction

  /** Новое название при action = PROMOTE; пусто — следующий по порядку. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CLASS_NAME, { message: 'Название класса слишком длинное' })
  newName?: string
}

/** Просмотр с учётом правок: что станет, если сделать именно так. Ничего не меняет. */
export class PreviewTransitionDto {
  @ApiProperty({ required: false, minimum: MIN_GRADE, maximum: MAX_GRADE })
  @IsOptional()
  @IsInt()
  @Min(MIN_GRADE)
  @Max(MAX_GRADE)
  lastGrade?: number

  @ApiProperty({ required: false })
  @IsOptional()
  @Strict()
  @IsBoolean()
  createFirstGrade?: boolean

  @ApiProperty({ required: false, type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @IsString({ each: true })
  repeatStudentIds?: string[]

  @ApiProperty({ required: false, type: [ClassChangeDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ClassChangeDto)
  changes?: ClassChangeDto[]
}

export class ApplyTransitionDto {
  /** Последний класс школы (по умолчанию 11): его класс выпускается. */
  @ApiProperty({ minimum: MIN_GRADE, maximum: MAX_GRADE })
  @IsInt()
  @Min(MIN_GRADE)
  @Max(MAX_GRADE)
  lastGrade!: number

  /** Создать пустые классы для новых первоклассников. */
  @ApiProperty()
  @Strict()
  @IsBoolean()
  createFirstGrade!: boolean

  /** Ученики, которые остаются в той же параллели (повторное обучение). */
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(2000)
  @IsString({ each: true })
  repeatStudentIds!: string[]

  /** Ручные правки по классам (название, выпуск, не меняется) — те же, что были в просмотре. */
  @ApiProperty({ required: false, type: [ClassChangeDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ClassChangeDto)
  changes?: ClassChangeDto[]

  /** Отпечаток из просмотра: если классы с тех пор изменились, перевод не применяется. */
  @ApiProperty()
  @IsString()
  fingerprint!: string

  /** Явное подтверждение: перевод сдвигает все классы и выпускает последнюю параллель. */
  @ApiProperty({ enum: [true] })
  @Strict()
  @Equals(true, { message: 'Подтвердите перевод' })
  confirm!: true

  /** Перевод уже делали недавно, и администратор подтверждает, что нужен ещё один. */
  @ApiProperty({ required: false })
  @IsOptional()
  @Strict()
  @IsBoolean()
  acknowledgeRepeat?: boolean
}
