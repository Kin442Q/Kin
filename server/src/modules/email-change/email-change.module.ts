import { Module } from '@nestjs/common'

import { MailModule } from '../mail/mail.module'
import { EmailChangeService } from './email-change.service'

/** Смена своего email с подтверждением письмом. PrismaService и ConfigService глобальные. */
@Module({
  imports: [MailModule],
  providers: [EmailChangeService],
  exports: [EmailChangeService],
})
export class EmailChangeModule {}
