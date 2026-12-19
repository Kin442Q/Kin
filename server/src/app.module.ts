import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler'
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core'
import { LoggerModule } from 'nestjs-pino'

import { configuration } from './config/configuration'
import { envValidationSchema } from './config/validation'

import { PrismaModule } from './infrastructure/prisma/prisma.module'
import { RedisModule } from './infrastructure/redis/redis.module'
import { BullInfraModule } from './infrastructure/bullmq/bull.module'

import { AuthModule } from './modules/auth/auth.module'
import { UsersModule } from './modules/users/users.module'
import { KindergartensModule } from './modules/kindergartens/kindergartens.module'
import { GroupsModule } from './modules/groups/groups.module'
import { StudentsModule } from './modules/students/students.module'
import { SchoolYearModule } from './modules/school-year/school-year.module'
import { TeachersModule } from './modules/teachers/teachers.module'
import { StaffModule } from './modules/staff/staff.module'
import { AttendanceModule } from './modules/attendance/attendance.module'
import { ScheduleModule } from './modules/schedule/schedule.module'
import { FinanceModule } from './modules/finance/finance.module'
import { PaymentsModule } from './modules/payments/payments.module'
import { ExpensesModule } from './modules/expenses/expenses.module'
import { ExtraIncomeModule } from './modules/extra-income/extra-income.module'
import { MenuModule } from './modules/menu/menu.module'
import { AnalyticsModule } from './modules/analytics/analytics.module'
import { NotificationsModule } from './modules/notifications/notifications.module'
import { HealthModule } from './modules/health/health.module'
import { MonitoringModule } from './modules/monitoring/monitoring.module'
import { MeetingsModule } from './modules/meetings/meetings.module'
import { TimeTrackingModule } from './modules/time-tracking/time-tracking.module'
import { ParentModule } from './modules/parent/parent.module'
import { DiaryModule } from './modules/diary/diary.module'
import { SchoolModule } from './modules/school/school.module'
import { DirectorReportsModule } from './modules/director-reports/director-reports.module'
import { PushModule } from './modules/push/push.module'
import { ParentSmsModule } from './modules/parent-sms/parent-sms.module'
import { GradeReminderModule } from './modules/grade-reminder/grade-reminder.module'
import { TermsModule } from './modules/terms/terms.module'
import { TermGradesModule } from './modules/term-grades/term-grades.module'
import { ChatModule } from './modules/chat/chat.module'
import { FeaturesModule } from './modules/features/features.module'
import { HomeworkStatusModule } from './modules/homework-status/homework-status.module'
import { StudentPortalModule } from './modules/student-portal/student-portal.module'
import { HomeroomModule } from './modules/homeroom/homeroom.module'
import { ParentVerdictModule } from './modules/parent-verdict/parent-verdict.module'
import { LibraryModule } from './modules/library/library.module'
import { QuizzesModule } from './modules/quizzes/quizzes.module'
import { ExamPrepModule } from './modules/exam-prep/exam-prep.module'
import { GamesModule } from './modules/games/games.module'
import { RegionsModule } from './modules/regions/regions.module'
import { MinistryModule } from './modules/ministry/ministry.module'
import { FilesModule } from './modules/files/files.module'
import { LessonMaterialsModule } from './modules/lesson-materials/lesson-materials.module'
import { FeatureGuard } from './modules/features/feature.guard'

import { JwtAuthGuard } from './common/guards/jwt-auth.guard'
import { DemoReadOnlyGuard } from './common/guards/demo-readonly.guard'
import { ViewerDenyGuard } from './common/guards/viewer-deny.guard'
import { LoggingInterceptor } from './common/interceptors/logging.interceptor'
import { scrubUrl } from './common/log-scrub'

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema: envValidationSchema,
    }),
    LoggerModule.forRoot({
      pinoHttp: {
        transport:
          process.env.NODE_ENV !== 'production'
            ? { target: 'pino-pretty', options: { singleLine: true } }
            : undefined,
        // В журнал не попадают токены: заголовки входа, cookie (и Set-Cookie в ответе с refresh-токеном),
        // ключ терминала и одноразовые токены в адресе запроса.
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers["x-terminal-api-key"]',
            'res.headers["set-cookie"]',
            'req.params.token',
            'req.query.token',
            'req.url',
          ],
          censor: (value: unknown, path: string[]) =>
            path[path.length - 1] === 'url' ? scrubUrl(String(value)) : '[Redacted]',
        },
      },
    }),
    ThrottlerModule.forRootAsync({
      useFactory: () => ({
        throttlers: [{
          ttl: parseInt(process.env.THROTTLE_TTL ?? '60', 10) * 1000,
          limit: parseInt(process.env.THROTTLE_LIMIT ?? '120', 10),
        }],
      }),
    }),

    // Инфраструктурные модули — глобальные
    PrismaModule,
    RedisModule,
    BullInfraModule,
    MonitoringModule,

    // Доменные модули
    AuthModule,
    UsersModule,
    KindergartensModule,
    GroupsModule,
    StudentsModule,
    SchoolYearModule,
    TeachersModule,
    StaffModule,
    AttendanceModule,
    ScheduleModule,
    FinanceModule,
    PaymentsModule,
    ExpensesModule,
    ExtraIncomeModule,
    MenuModule,
    AnalyticsModule,
    NotificationsModule,
    HealthModule,
    MeetingsModule,
    TimeTrackingModule,
    ParentModule,
    DiaryModule,
    SchoolModule,
    DirectorReportsModule,
    PushModule,
    ParentSmsModule,
    GradeReminderModule,
    TermsModule,
    TermGradesModule,
    ChatModule,
    FeaturesModule,
    HomeworkStatusModule,
    StudentPortalModule,
    HomeroomModule,
    ParentVerdictModule,
    LibraryModule,
    QuizzesModule,
    ExamPrepModule,
    GamesModule,
    RegionsModule,
    MinistryModule,
    FilesModule,
    LessonMaterialsModule,
  ],
  providers: [
    // Глобальный JWT-guard. Эндпоинты с @Public() пропускают его.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // Разделы платформы: ручки с @Feature('x') закрыты, если раздел
    // выключен для учреждения. Идёт после JWT — нужен req.user.
    { provide: APP_GUARD, useClass: FeatureGuard },
    // Наблюдатель (министерство, районные отделы): закрыто всё, кроме ручек с @AllowViewer().
    { provide: APP_GUARD, useClass: ViewerDenyGuard },
    // Демо read-only: после JWT блокирует мутации для демо-пользователей.
    { provide: APP_GUARD, useClass: DemoReadOnlyGuard },
    // Глобальный rate-limiting.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Глобальный логгер запросов.
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
  ],
})
export class AppModule {}
