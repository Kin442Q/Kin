import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger'

import { AttendanceService } from './attendance.service'
import {
  AbsencesQueryDto,
  MarkAttendanceDto,
  MarkLessonAbsenceDto,
  SummaryQueryDto,
} from './dto/attendance.dto'
import { Roles } from '../../common/decorators/roles.decorator'
import { RolesGuard } from '../../common/guards/roles.guard'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { AuthUser } from '../../common/types/jwt-payload'
import { Feature } from '../../common/decorators/feature.decorator'

@ApiTags('attendance')
@ApiBearerAuth()
@Feature('attendance')
@Controller({ path: 'attendance', version: '1' })
@UseGuards(RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN', 'TEACHER')
export class AttendanceController {
  constructor(private readonly service: AttendanceService) {}

  @Get()
  @ApiOperation({ summary: 'Журнал на день' })
  @ApiQuery({ name: 'date', description: 'YYYY-MM-DD' })
  @ApiQuery({ name: 'groupId', required: false })
  listByDay(
    @CurrentUser() user: AuthUser,
    @Query('date') date: string,
    @Query('groupId') groupId?: string,
  ) {
    return this.service.listByDay(user, { date, groupId })
  }

  @Get('absences')
  @ApiOperation({ summary: 'Пропуски класса за период (всё, кроме «присутствует»)' })
  absences(@CurrentUser() user: AuthUser, @Query() query: AbsencesQueryDto) {
    return this.service.listAbsences(user, query)
  }

  @Get('summary')
  @ApiOperation({ summary: 'Сводка по дням и классам: отмечено и присутствует' })
  summary(@CurrentUser() user: AuthUser, @Query() query: SummaryQueryDto) {
    return this.service.summary(user, query)
  }

  @Post('mark')
  @ApiOperation({ summary: 'Отметить присутствие/отсутствие (директору школы — 403)' })
  mark(@CurrentUser() user: AuthUser, @Body() dto: MarkAttendanceDto) {
    return this.service.mark(user, dto)
  }

  @Post('lesson')
  @ApiOperation({ summary: '«Не был на уроке»: поставить или снять (директору школы — 403)' })
  markLesson(@CurrentUser() user: AuthUser, @Body() dto: MarkLessonAbsenceDto) {
    return this.service.markLesson(user, dto)
  }

  @Get('stats')
  @ApiOperation({ summary: 'Статистика по группе за период' })
  @Roles('SUPER_ADMIN', 'ADMIN')
  stats(
    @Query('groupId') groupId: string,
    @Query('from') from: string,
    @Query('to') to: string,
  ) {
    return this.service.groupStats(groupId, from, to)
  }
}
