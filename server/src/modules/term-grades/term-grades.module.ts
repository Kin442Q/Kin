import { Body, Controller, Delete, Get, Module, Put, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsString, Max, Min, ValidateIf, ValidateNested } from 'class-validator'

import { Roles } from '../../common/decorators/roles.decorator'
import { RolesGuard } from '../../common/guards/roles.guard'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { Feature } from '../../common/decorators/feature.decorator'
import type { AuthUser } from '../../common/types/jwt-payload'
import { ClassAccessModule } from '../class-access/class-access.module'
import { TermGradesService } from './term-grades.service'

class ClassTermGradesQuery {
  @IsString() termId!: string
  @IsString() subjectId!: string
  @IsString() groupId!: string
}

class StudentTermGradeQuery {
  @IsString() termId!: string
  @IsString() subjectId!: string
  @IsString() studentId!: string
}

class SetTermGradeDto extends StudentTermGradeQuery {
  /** Точную границу (5 или 10) проверяет сервис по шкале школы. */
  @IsInt() @Min(1) @Max(10) value!: number
}

class YearGradesQuery {
  @IsString() subjectId!: string
  @IsString() groupId!: string
}

class YearMarkDto {
  @IsString() studentId!: string
  @IsInt() @Min(1) @Max(4) quarter!: number
  /** null — убрать оценку учителя. */
  @ValidateIf((o: YearMarkDto) => o.value !== null)
  @IsInt() @Min(1) @Max(10) value!: number | null
}

class SetYearGradesDto extends YearGradesQuery {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(400)
  @ValidateNested({ each: true })
  @Type(() => YearMarkDto)
  marks!: YearMarkDto[]
}

@ApiTags('term-grades')
@ApiBearerAuth()
@Feature('grades', 'terms')
@Controller({ path: 'term-grades', version: '1' })
@UseGuards(RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN', 'TEACHER')
class TermGradesController {
  constructor(private readonly service: TermGradesService) {}

  @Get()
  @ApiOperation({ summary: 'Итоги четверти класса по предмету: расчёт и оценка учителя' })
  list(@CurrentUser() user: AuthUser, @Query() query: ClassTermGradesQuery) {
    return this.service.list(user, query)
  }

  @Get('year')
  @ApiOperation({ summary: 'Итоговые класса за год: четыре четверти, полугодовые и годовая' })
  year(@CurrentUser() user: AuthUser, @Query() query: YearGradesQuery) {
    return this.service.year(user, query)
  }

  @Put('year')
  @Roles('TEACHER')
  @ApiOperation({ summary: 'Поставить итоги четвертей всему классу (только учитель)' })
  setYear(@CurrentUser() user: AuthUser, @Body() dto: SetYearGradesDto) {
    return this.service.setYear(user, dto)
  }

  @Put()
  @Roles('TEACHER')
  @ApiOperation({ summary: 'Поставить или изменить итог четверти (только учитель)' })
  set(@CurrentUser() user: AuthUser, @Body() dto: SetTermGradeDto) {
    return this.service.set(user, dto)
  }

  @Delete()
  @Roles('TEACHER')
  @ApiOperation({ summary: 'Сбросить оценку учителя: снова действует расчётный итог' })
  reset(@CurrentUser() user: AuthUser, @Query() query: StudentTermGradeQuery) {
    return this.service.reset(user, query)
  }
}

@Module({
  imports: [ClassAccessModule],
  controllers: [TermGradesController],
  providers: [TermGradesService],
})
export class TermGradesModule {}
