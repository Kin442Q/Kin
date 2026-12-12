import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger'

import { SchoolYearService } from './school-year.service'
import { ApplyTransitionDto, PreviewTransitionDto } from './school-year.dto'
import { Roles } from '../../common/decorators/roles.decorator'
import { RolesGuard } from '../../common/guards/roles.guard'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { Feature } from '../../common/decorators/feature.decorator'
import type { AuthUser } from '../../common/types/jwt-payload'

/** «false» и «0» в query приходят строками: Boolean('false') был бы true, поэтому разбираем сами. */
function flag(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback
  return !['false', '0', 'no', 'off'].includes(v.toLowerCase())
}

@ApiTags('school-year')
@ApiBearerAuth()
@Feature('groups')
@Controller({ path: 'school-year', version: '1' })
@UseGuards(RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN')
export class SchoolYearController {
  constructor(private readonly service: SchoolYearService) {}

  @Get('transition/preview')
  @ApiOperation({ summary: 'Просмотр перевода на новый учебный год: что станет с каждым классом (ничего не меняет)' })
  @ApiQuery({ name: 'lastGrade', required: false })
  @ApiQuery({ name: 'createFirstGrade', required: false })
  preview(
    @CurrentUser() user: AuthUser,
    @Query('lastGrade') lastGrade?: string,
    @Query('createFirstGrade') createFirstGrade?: string,
  ) {
    return this.service.preview(user, {
      lastGrade: lastGrade === undefined || lastGrade === '' ? undefined : Number(lastGrade),
      createFirstGrade: flag(createFirstGrade, true),
    })
  }

  @Post('transition/preview')
  @HttpCode(200)
  @ApiOperation({ summary: 'Просмотр перевода с ручными правками (название класса, выпуск, второй год). Ничего не меняет' })
  previewWithChanges(@CurrentUser() user: AuthUser, @Body() dto: PreviewTransitionDto) {
    return this.service.preview(user, dto)
  }

  @Post('transition')
  @HttpCode(200)
  @ApiOperation({ summary: 'Перевести школу на новый учебный год: классы на год вперёд, последняя параллель выпускается' })
  apply(@CurrentUser() user: AuthUser, @Body() dto: ApplyTransitionDto) {
    return this.service.apply(user, dto)
  }
}
