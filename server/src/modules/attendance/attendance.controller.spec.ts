import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { getQueueToken } from '@nestjs/bullmq'

import { AttendanceController } from './attendance.controller'
import { AttendanceService } from './attendance.service'
import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { RedisService } from '../../infrastructure/redis/redis.service'
import { QUEUE_ATTENDANCE_NOTICE } from '../../infrastructure/bullmq/bull.module'
import { createPrismaMock, PrismaMock } from '../../test-utils/prisma-mock'
import type { AuthUser } from '../../common/types/jwt-payload'

/**
 * GET /v1/attendance/stats по HTTP: настоящие контроллер, сервис, проверка ролей и параметров.
 * Подменены только база и вход (пользователь кладётся в запрос напрямую).
 */
describe('GET /v1/attendance/stats', () => {
  const adminK1: AuthUser = {
    sub: 'admin',
    email: 'admin@kg.tj',
    role: 'ADMIN',
    kindergartenId: 'k1',
    groupId: null,
    childId: null,
  }
  const query = 'groupId=g1&from=2026-11-01&to=2026-11-30'

  let app: INestApplication
  let url: string
  let prisma: PrismaMock
  let user: AuthUser

  const get = (search: string) => fetch(`${url}/v1/attendance/stats?${search}`)

  beforeAll(async () => {
    prisma = createPrismaMock()
    const ref = await Test.createTestingModule({
      controllers: [AttendanceController],
      providers: [
        AttendanceService,
        { provide: PrismaService, useValue: prisma },
        { provide: RedisService, useValue: { delByPattern: jest.fn() } },
        { provide: getQueueToken(QUEUE_ATTENDANCE_NOTICE), useValue: {} },
      ],
    }).compile()

    app = ref.createNestApplication({ logger: false })
    app.use((req: { user?: AuthUser }, _res: unknown, next: () => void) => {
      req.user = user
      next()
    })
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })
    // те же настройки, что в main.ts
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    )
    await app.listen(0, '127.0.0.1')
    url = await app.getUrl()
  })

  afterAll(async () => {
    await app.close()
  })

  beforeEach(() => {
    jest.clearAllMocks()
    user = adminK1
    prisma.group.findUnique.mockResolvedValue({ id: 'g1', kindergartenId: 'k1' })
    prisma.$queryRaw.mockResolvedValue([{ status: 'PRESENT', count: 18n }])
  })

  it('класс своей школы читается', async () => {
    const res = await get(query)

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual([{ status: 'PRESENT', count: 18 }])
  })

  it('класс другой школы — 403 без чисел', async () => {
    prisma.group.findUnique.mockResolvedValue({ id: 'g1', kindergartenId: 'k2' })

    const res = await get(query)

    expect(res.status).toBe(403)
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })

  it('нет такого класса — 404', async () => {
    prisma.group.findUnique.mockResolvedValue(null)

    expect((await get(query)).status).toBe(404)
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })

  it.each(['TEACHER', 'PARENT', 'STUDENT', 'VIEWER'] as const)('%s — 403', async (role) => {
    user = { ...adminK1, role }

    expect((await get(query)).status).toBe(403)
    expect(prisma.group.findUnique).not.toHaveBeenCalled()
  })

  it.each([
    ['без класса', 'from=2026-11-01&to=2026-11-30'],
    ['без начала периода', 'groupId=g1&to=2026-11-30'],
    ['без конца периода', 'groupId=g1&from=2026-11-01'],
    ['начало — не дата', 'groupId=g1&from=вчера&to=2026-11-30'],
    ['конец — не дата', 'groupId=g1&from=2026-11-01&to=30.11.2026'],
    ['лишний параметр', `${query}&kindergartenId=k2`],
  ])('%s — 400, в базу не ходим', async (_what, search) => {
    expect((await get(search)).status).toBe(400)
    expect(prisma.group.findUnique).not.toHaveBeenCalled()
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })
})
