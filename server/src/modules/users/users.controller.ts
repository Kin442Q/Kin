import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  UseGuards,
  Req,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { IsBoolean } from 'class-validator'
import { UsersService } from './users.service'
import { Roles } from '../../common/decorators/roles.decorator'
import { RolesGuard } from '../../common/guards/roles.guard'
import type { AuthUser } from '../../common/types/jwt-payload'
import { Feature } from '../../common/decorators/feature.decorator'

interface RequestWithUser {
  user: AuthUser
}

class SetActiveDto {
  @IsBoolean() isActive!: boolean
}

@ApiTags('users')
@ApiBearerAuth()
@Feature('teachers')
@Controller({ path: 'users', version: '1' })
@UseGuards(RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN')
export class UsersController {
  constructor(private readonly service: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Список всех пользователей садика' })
  list(@Req() req: RequestWithUser) {
    return this.service.list({ kindergartenId: req.user.kindergartenId })
  }

  @Get('teachers')
  @ApiOperation({ summary: 'Список учителей садика' })
  listTeachers(@Req() req: RequestWithUser) {
    return this.service.listTeachers({
      kindergartenId: req.user.kindergartenId,
    })
  }

  @Post('teacher')
  @ApiOperation({ summary: 'Создать учителя (от имени SUPER_ADMIN/ADMIN)' })
  createTeacher(
    @Req() req: RequestWithUser,
    @Body()
    dto: {
      fullName: string
      phone: string
      /** Обязателен: на него приходит приглашение со ссылкой для пароля */
      email: string
      groupId?: string
    },
  ) {
    return this.service.createTeacher(
      { kindergartenId: req.user.kindergartenId },
      dto,
    )
  }

  @Patch('teacher/:id')
  @ApiOperation({ summary: 'Обновить учителя' })
  updateTeacher(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body()
    dto: {
      fullName?: string
      phone?: string
      email?: string
      groupId?: string | null
      teachingGroupIds?: string[]
    },
  ) {
    return this.service.updateTeacher(
      { kindergartenId: req.user.kindergartenId, sub: req.user.sub },
      id,
      dto,
    )
  }

  @Delete('teacher/:id')
  @ApiOperation({ summary: 'Удалить учителя' })
  deleteTeacher(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.service.deleteTeacher(
      { kindergartenId: req.user.kindergartenId },
      id,
    )
  }

  @Patch(':id/active')
  @ApiOperation({ summary: 'Активировать/деактивировать пользователя' })
  setActive(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() body: SetActiveDto,
  ) {
    return this.service.setActive(
      { kindergartenId: req.user.kindergartenId, sub: req.user.sub, role: req.user.role },
      id,
      body.isActive,
    )
  }
}
