import { INestApplication, ValidationPipe } from '@nestjs/common'
import { Test } from '@nestjs/testing'

// у supertest в проекте нет типов (@types/supertest не ставили)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const request: any = require('supertest')

import { ParentSmsController } from './parent-sms.controller'
import { ParentSmsService } from './parent-sms.service'

/** Настоящий HTTP: кто может нажать кнопку, что принимает тело запроса и что уходит в ответ. */
describe('ParentSmsController (HTTP)', () => {
  let app: INestApplication
  const service = {
    give: jest.fn().mockResolvedValue({ sent: true, outcome: 'CREATED', relation: 'MOTHER', phone: '+992921234567', at: 'now' }),
    newPassword: jest.fn().mockResolvedValue({ sent: true, outcome: 'PASSWORD_RESET', relation: 'MOTHER', phone: '+992921234567', at: 'now' }),
    status: jest.fn().mockResolvedValue({ studentId: 's1', configured: true, items: [] }),
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [ParentSmsController],
      providers: [{ provide: ParentSmsService, useValue: service }],
    }).compile()
    app = mod.createNestApplication()
    // как в main.ts
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true, transformOptions: { enableImplicitConversion: true } }))
    // вместо JWT: роль берём из заголовка
    app.use((req: any, _res: unknown, next: () => void) => {
      const role = req.headers['x-role']
      if (role) req.user = { sub: 'u1', email: 'u@x.tj', role, kindergartenId: 'school-1' }
      next()
    })
    await app.init()
  })
  afterAll(() => app.close())
  beforeEach(() => jest.clearAllMocks())

  const post = (role: string | null, body: object) => {
    const r = request(app.getHttpServer()).post('/students/s1/parent-access')
    return (role ? r.set('x-role', role) : r).send(body)
  }

  it.each(['ADMIN', 'SUPER_ADMIN', 'TEACHER'])('%s может нажать', async (role) => {
    const res = await post(role, { relation: 'MOTHER' })
    expect(res.status).toBe(200)
    expect(service.give).toHaveBeenCalledWith(expect.objectContaining({ role }), 's1', 'MOTHER')
  })

  it.each(['PARENT', 'STUDENT', 'VIEWER'])('%s — 403, SMS не уходит', async (role) => {
    expect((await post(role, { relation: 'MOTHER' })).status).toBe(403)
    expect((await request(app.getHttpServer()).get('/students/s1/parent-access').set('x-role', role)).status).toBe(403)
    expect(service.give).not.toHaveBeenCalled()
    expect(service.status).not.toHaveBeenCalled()
  })

  it('без входа — 403', async () => {
    expect((await post(null, { relation: 'MOTHER' })).status).toBe(403)
    expect(service.give).not.toHaveBeenCalled()
  })

  it('принимает только «мама» или «папа»; номер и пароль в запросе не принимаются вовсе', async () => {
    expect((await post('ADMIN', { relation: 'FATHER' })).status).toBe(200)
    expect((await post('ADMIN', { relation: 'GRANDMA' })).status).toBe(400)
    expect((await post('ADMIN', {})).status).toBe(400)
    // номер берётся из карточки ученика, а не из запроса
    expect((await post('ADMIN', { relation: 'MOTHER', phone: '+992900000000' })).status).toBe(400)
    // пароль не задаёт никто
    expect((await post('ADMIN', { relation: 'MOTHER', password: 'abcdefgh' })).status).toBe(400)
    expect(service.give).toHaveBeenCalledTimes(1)
  })

  describe('«Выдать новый пароль» — отдельный маршрут', () => {
    const reset = (role: string | null, body: object) => {
      const r = request(app.getHttpServer()).post('/students/s1/parent-access/new-password')
      return (role ? r.set('x-role', role) : r).send(body)
    }

    it.each(['ADMIN', 'SUPER_ADMIN', 'TEACHER'])('%s может нажать, и вызывается именно смена пароля, а не «Дать доступ»', async (role) => {
      const res = await reset(role, { relation: 'FATHER' })
      expect(res.status).toBe(200)
      expect(service.newPassword).toHaveBeenCalledWith(expect.objectContaining({ role }), 's1', 'FATHER')
      expect(service.give).not.toHaveBeenCalled()
    })

    it.each(['PARENT', 'STUDENT', 'VIEWER'])('%s — 403, пароль не меняется', async (role) => {
      expect((await reset(role, { relation: 'MOTHER' })).status).toBe(403)
      expect(service.newPassword).not.toHaveBeenCalled()
    })

    it('без входа — 403; номер и пароль в запросе не принимаются', async () => {
      expect((await reset(null, { relation: 'MOTHER' })).status).toBe(403)
      expect((await reset('ADMIN', { relation: 'GRANDMA' })).status).toBe(400)
      expect((await reset('ADMIN', { relation: 'MOTHER', password: 'abcdefgh' })).status).toBe(400)
      expect((await reset('ADMIN', { relation: 'MOTHER', phone: '+992900000000' })).status).toBe(400)
      expect(service.newPassword).not.toHaveBeenCalled()
    })
  })

  it('состояние читается тем же кругом лиц', async () => {
    const res = await request(app.getHttpServer()).get('/students/s1/parent-access').set('x-role', 'TEACHER')
    expect(res.status).toBe(200)
    expect(service.status).toHaveBeenCalledWith(expect.objectContaining({ role: 'TEACHER' }), 's1')
  })
})
