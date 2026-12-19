import { ApiProperty } from '@nestjs/swagger'
import { AttendanceStatus } from '@prisma/client'
import { IsBoolean, IsDateString, IsEnum, IsOptional, IsString } from 'class-validator'

export class MarkAttendanceDto {
  @ApiProperty()
  @IsString()
  studentId!: string

  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateString()
  date!: string

  @ApiProperty({ enum: AttendanceStatus })
  @IsEnum(AttendanceStatus)
  status!: AttendanceStatus

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  note?: string
}

/** «Не был на уроке» (absent = true) или снять эту отметку. */
export class MarkLessonAbsenceDto {
  @ApiProperty()
  @IsString()
  studentId!: string

  @ApiProperty()
  @IsString()
  subjectId!: string

  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateString()
  date!: string

  @ApiProperty()
  @IsBoolean()
  absent!: boolean
}

/** Сводка посещаемости за период — для главной директора и страниц классов. */
export class SummaryQueryDto {
  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateString()
  from!: string

  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateString()
  to!: string

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  groupId?: string
}

/** Пропуски класса за период — для «н» в журнале оценок. */
export class AbsencesQueryDto {
  @ApiProperty()
  @IsString()
  groupId!: string

  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateString()
  from!: string

  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateString()
  to!: string

  @ApiProperty({ required: false, description: 'Добавить пропуски уроков этого предмета' })
  @IsOptional()
  @IsString()
  subjectId?: string
}
