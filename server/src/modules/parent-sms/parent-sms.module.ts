import { Module } from '@nestjs/common'

import { ParentSmsController } from './parent-sms.controller'
import { ParentSmsService } from './parent-sms.service'
import { ClassAccessModule } from '../class-access/class-access.module'

/** Доступ родителю по SMS (логин = номер телефона, пароль создаёт система). PrismaService и SmsService глобальные. */
@Module({
  imports: [ClassAccessModule],
  controllers: [ParentSmsController],
  providers: [ParentSmsService],
  exports: [ParentSmsService],
})
export class ParentSmsModule {}
