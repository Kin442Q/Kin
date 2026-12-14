import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'

import { ParentSmsService } from './parent-sms.service'
import { GiveParentAccessDto } from './parent-sms.dto'
import { Roles } from '../../common/decorators/roles.decorator'
import { RolesGuard } from '../../common/guards/roles.guard'
import { Feature } from '../../common/decorators/feature.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { AuthUser } from '../../common/types/jwt-payload'

/** Доступ родителю по SMS: кнопка «Дать доступ» рядом с номером мамы или папы в карточке ученика. */
@ApiTags('parent-access')
@ApiBearerAuth()
@Feature('students')
@Controller({ path: 'students/:studentId/parent-access', version: '1' })
@UseGuards(RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN', 'TEACHER')
export class ParentSmsController {
  constructor(private readonly service: ParentSmsService) {}

  @Get()
  @ApiOperation({ summary: 'Состояние доступа мамы и папы: номер, есть ли аккаунт, когда и чем закончилась последняя SMS' })
  status(@Param('studentId') studentId: string, @CurrentUser() user: AuthUser) {
    return this.service.status(user, studentId)
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Дать доступ маме или папе: система сама создаёт пароль и шлёт SMS на номер из карточки. Пароль в ответе не возвращается никогда',
  })
  give(@Param('studentId') studentId: string, @Body() dto: GiveParentAccessDto, @CurrentUser() user: AuthUser) {
    return this.service.give(user, studentId, dto.relation)
  }
}
