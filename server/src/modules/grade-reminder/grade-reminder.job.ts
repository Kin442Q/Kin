import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq'
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common'
import { Job, Queue } from 'bullmq'

import { QUEUE_GRADE_REMINDER } from '../../infrastructure/bullmq/bull.module'
import { FOLLOWUP_CRON, formatReminderTime, REMINDER_TIME_ZONE, reminderCron } from './grade-reminder.rules'
import { FollowupSummary, GradeReminderService, ReminderSummary } from './grade-reminder.service'

export const GRADE_REMINDER_SCHEDULER_ID = 'grade-reminder-daily'
export const GRADE_FOLLOWUP_SCHEDULER_ID = 'grade-followup-tick'

/** Воркер: утреннее напоминание («daily») и проверка «кому пора после уроков» («followup»). */
@Processor(QUEUE_GRADE_REMINDER)
export class GradeReminderProcessor extends WorkerHost {
  constructor(private readonly reminders: GradeReminderService) {
    super()
  }

  async process(job: Job): Promise<ReminderSummary | FollowupSummary> {
    return job.name === 'followup' ? this.reminders.runFollowup() : this.reminders.run()
  }
}

/**
 * Ставит задания в очередь. Расписания в Redis — по одному на сервер (по фиксированному id): перезапуск и второй
 * экземпляр их не дублируют, а новые настройки заменяют старые.
 */
@Injectable()
export class GradeReminderScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(GradeReminderScheduler.name)

  constructor(
    @InjectQueue(QUEUE_GRADE_REMINDER) private readonly queue: Queue,
    private readonly reminders: GradeReminderService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const { time, followupDelay, noScheduleTime } = this.reminders

    await this.schedule(
      GRADE_REMINDER_SCHEDULER_ID,
      'daily',
      time && reminderCron(time),
      time
        ? `Утреннее напоминание: ${formatReminderTime(time)} (${REMINDER_TIME_ZONE}), кроме воскресенья`
        : 'Утреннее напоминание выключено (GRADE_REMINDER_TIME=off)',
    )

    const withoutSchedule = noScheduleTime ? `в ${formatReminderTime(noScheduleTime)}` : 'не отправляется'
    await this.schedule(
      GRADE_FOLLOWUP_SCHEDULER_ID,
      'followup',
      followupDelay === null ? null : FOLLOWUP_CRON,
      followupDelay === null
        ? 'Напоминание после уроков выключено (GRADE_FOLLOWUP_DELAY_MINUTES=off)'
        : `Напоминание после уроков: через ${followupDelay} мин после последнего урока, без расписания — ${withoutSchedule}`,
    )
  }

  private async schedule(id: string, name: string, pattern: string | null, message: string): Promise<void> {
    try {
      if (pattern) {
        await this.queue.upsertJobScheduler(id, { pattern, tz: REMINDER_TIME_ZONE }, { name })
      } else {
        await this.queue.removeJobScheduler(id)
      }
      this.logger.log(message)
    } catch (e) {
      // без Redis сервер всё равно жив, просто напоминаний не будет
      this.logger.warn(`Не удалось поставить напоминание об оценках (${name}): ${e}`)
    }
  }
}
