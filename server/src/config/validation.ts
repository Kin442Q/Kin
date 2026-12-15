import * as Joi from 'joi'

/**
 * Joi-схема валидации env-переменных. Падает при старте, если что-то не задано
 * — это намеренно: лучше упасть на bootstrap, чем в проде на первом запросе.
 */
export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  PORT: Joi.number().port().default(4000),
  CORS_ORIGIN: Joi.string().required(),

  DATABASE_URL: Joi.string().uri({ scheme: ['postgresql', 'postgres'] }).required(),

  REDIS_HOST: Joi.string().required(),
  REDIS_PORT: Joi.number().port().default(6379),
  REDIS_PASSWORD: Joi.string().optional().allow(''),

  JWT_ACCESS_SECRET: Joi.string().min(16).required(),
  JWT_REFRESH_SECRET: Joi.string().min(16).required(),
  JWT_ACCESS_TTL: Joi.string().default('15m'),
  JWT_REFRESH_TTL: Joi.string().default('30d'),
  STUDENT_LINK_SECRET: Joi.string().min(16).optional().allow(''),

  THROTTLE_TTL: Joi.number().default(60),
  THROTTLE_LIMIT: Joi.number().default(120),

  RESEND_API_KEY: Joi.string().optional().allow(''),
  RESEND_API_URL: Joi.string().uri().optional().allow(''),
  MAIL_FROM: Joi.string().optional().allow(''),
  APP_URL: Joi.string().uri().optional().allow(''),

  /** SMS: имя адаптера (пусто — SMS выключены), ключ провайдера и имя отправителя. */
  SMS_PROVIDER: Joi.string().optional().allow(''),
  SMS_API_KEY: Joi.string().optional().allow(''),
  SMS_SENDER: Joi.string().optional().allow(''),
  /** Число (id имени отправителя у ROW SMS). Строкой: опечатка не должна ронять весь сервер при запуске — SMS просто не подключатся. */
  SMS_ALIAS_ID: Joi.string().optional().allow(''),
  /** Только для разработки (SMS_PROVIDER=capture): файл, куда пишутся SMS вместо отправки. */
  SMS_CAPTURE_FILE: Joi.string().optional().allow(''),

  /** Сколько прокси перед сервером (по умолчанию 1, как на Railway): от этого зависит настоящий адрес клиента для лимита запросов. */
  TRUST_PROXY: Joi.string().optional().allow(''),

  /** Адреса (через запятую), куда писать об ошибках сервера. Нужен RESEND_API_KEY. */
  ALERT_EMAIL: Joi.string().optional().allow(''),

  /** Когда напоминать учителям об оценках: «ЧЧ:ММ» по Душанбе (по умолчанию 08:30) или «off». */
  GRADE_REMINDER_TIME: Joi.string().optional().allow(''),
  /** Напоминание после уроков: минут после последнего урока (15) или «off»; время без расписания (15:00) или «off». */
  GRADE_FOLLOWUP_DELAY_MINUTES: Joi.string().optional().allow(''),
  GRADE_FOLLOWUP_NO_SCHEDULE_TIME: Joi.string().optional().allow(''),

  TELEGRAM_BOT_TOKEN: Joi.string().optional().allow(''),
  TELEGRAM_CHAT_ID: Joi.string().optional().allow(''),

  STORAGE_DRIVER: Joi.string().valid('local').default('local'),
  STORAGE_DIR: Joi.string().optional().allow(''),
  STORAGE_QUOTA_MB: Joi.number().integer().min(1).default(2048),
})
