import { BullModule } from '@nestjs/bullmq'
import { Module } from '@nestjs/common'

import { QUEUE_GRADE_REMINDER } from '../../infrastructure/bullmq/bull.module'
import { GradeReminderProcessor, GradeReminderScheduler } from './grade-reminder.job'
import { GradeReminderService } from './grade-reminder.service'

@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_GRADE_REMINDER })],
  providers: [GradeReminderService, GradeReminderProcessor, GradeReminderScheduler],
})
export class GradeReminderModule {}
