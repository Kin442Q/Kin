import { INestApplication, ValidationPipe } from '@nestjs/common'
import { Test } from '@nestjs/testing'

// у supertest в проекте нет типов (@types/supertest не ставили)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const request: any = require('supertest')

import { SchoolYearController } from './school-year.controller'
import { SchoolYearService } from './school-year.service'

/** Настоящий HTTP: кто может перевести школу, что принимает тело запроса. */
describe('SchoolYearController (HTTP)', () => {
  let app: INestApplication
  const service = {
    preview: jest.fn().mockResolvedValue({ classes: [], newClasses: [], totals: {}, fingerprint: 'f', alreadyDoneAt: null }),
    apply: jest.fn().mockResolvedValue({ promotedClasses: 1, graduatedClasses: 0, graduatedStudents: 0, repeatedStudents: 0, createdClasses: [] }),
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [SchoolYearController],
      providers: [{ provide: SchoolYearService, useValue: service }],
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

  const body = (extra: object = {}) => ({
    lastGrade: 11,
    createFirstGrade: true,
    repeatStudentIds: [],
    fingerprint: 'abc',
    confirm: true,
    ...extra,
  })
  const post = (role: string | null, b: object) => {
    const r = request(app.getHttpServer()).post('/school-year/transition')
    return (role ? r.set('x-role', role) : r).send(b)
  }
  const get = (role: string | null, q = '') => {
    const r = request(app.getHttpServer()).get(`/school-year/transition/preview${q}`)
    return role ? r.set('x-role', role) : r
  }

  it.each(['ADMIN', 'SUPER_ADMIN'])('%s может смотреть и переводить', async (role) => {
    expect((await get(role)).status).toBe(200)
    expect((await post(role, body())).status).toBe(200)
    expect(service.apply).toHaveBeenCalledWith(expect.objectContaining({ role }), expect.objectContaining({ lastGrade: 11, confirm: true }))
  })

  it.each(['TEACHER', 'PARENT', 'STUDENT', 'VIEWER'])('%s — 403, ничего не происходит', async (role) => {
    expect((await get(role)).status).toBe(403)
    expect((await post(role, body())).status).toBe(403)
    expect(service.preview).not.toHaveBeenCalled()
    expect(service.apply).not.toHaveBeenCalled()
  })

  it('без входа — 403', async () => {
    expect((await get(null)).status).toBe(403)
    expect((await post(null, body())).status).toBe(403)
    expect(service.apply).not.toHaveBeenCalled()
  })

  const postPreview = (role: string | null, b: object) => {
    const r = request(app.getHttpServer()).post('/school-year/transition/preview')
    return (role ? r.set('x-role', role) : r).send(b)
  }

  it('просмотр с правками (POST) принимает названия классов', async () => {
    const changes = [{ groupId: 'g1', action: 'PROMOTE', newName: '2В' }, { groupId: 'g2', action: 'GRADUATE' }]
    const res = await postPreview('ADMIN', { lastGrade: 11, createFirstGrade: false, repeatStudentIds: ['s1'], changes })
    expect(res.status).toBe(200)
    expect(service.preview).toHaveBeenCalledWith(expect.objectContaining({ role: 'ADMIN' }), expect.objectContaining({ lastGrade: 11, createFirstGrade: false, repeatStudentIds: ['s1'], changes }))
  })

  it('просмотр с правками: пустое тело допустимо; неверное действие и лишние поля — 400', async () => {
    expect((await postPreview('ADMIN', {})).status).toBe(200)
    expect((await postPreview('ADMIN', { changes: [{ groupId: 'g1', action: 'DELETE' }] })).status).toBe(400)
    expect((await postPreview('ADMIN', { changes: [{ groupId: 'g1', action: 'KEEP', isActive: false }] })).status).toBe(400)
    expect((await postPreview('ADMIN', { changes: [{ groupId: 'g1', action: 'PROMOTE', newName: 'А'.repeat(51) }] })).status).toBe(400)
    expect((await postPreview('ADMIN', { lastGrade: 12 })).status).toBe(400)
  })

  it('учитель не может смотреть перевод с правками', async () => {
    expect((await postPreview('TEACHER', {})).status).toBe(403)
    expect(service.preview).not.toHaveBeenCalled()
  })

  it('перевод принимает правки по классам и передаёт их в сервис', async () => {
    const changes = [{ groupId: 'g1', action: 'PROMOTE', newName: '2В' }]
    expect((await post('ADMIN', body({ changes }))).status).toBe(200)
    expect(service.apply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ changes }))
    expect((await post('ADMIN', body({ changes: [{ groupId: 'g1', action: 'EXPLODE' }] }))).status).toBe(400)
  })

  it('без подтверждения (confirm: true) перевод не выполняется', async () => {
    const { confirm: _omit, ...noConfirm } = body() as any
    expect((await post('ADMIN', noConfirm)).status).toBe(400)
    expect((await post('ADMIN', body({ confirm: false }))).status).toBe(400)
    expect((await post('ADMIN', body({ confirm: 'yes' }))).status).toBe(400)
    expect(service.apply).not.toHaveBeenCalled()
  })

  it('проверяет тело: последний класс 1–11, список id строками, отпечаток обязателен, лишних полей нет', async () => {
    expect((await post('ADMIN', body({ lastGrade: 0 }))).status).toBe(400)
    expect((await post('ADMIN', body({ lastGrade: 12 }))).status).toBe(400)
    expect((await post('ADMIN', body({ repeatStudentIds: [1, 2] }))).status).toBe(400)
    expect((await post('ADMIN', body({ createFirstGrade: 'maybe' }))).status).toBe(400)
    const { fingerprint: _f, ...noPrint } = body() as any
    expect((await post('ADMIN', noPrint)).status).toBe(400)
    expect((await post('ADMIN', body({ kindergartenId: 'other-school' }))).status).toBe(400)
    expect(service.apply).not.toHaveBeenCalled()
    expect((await post('ADMIN', body({ repeatStudentIds: ['s1', 's2'], acknowledgeRepeat: true }))).status).toBe(200)
  })

  it('в просмотре «false» в запросе — это false, а не «непустая строка»', async () => {
    await get('ADMIN', '?lastGrade=9&createFirstGrade=false')
    expect(service.preview).toHaveBeenLastCalledWith(expect.anything(), { lastGrade: 9, createFirstGrade: false })
    await get('ADMIN')
    expect(service.preview).toHaveBeenLastCalledWith(expect.anything(), { lastGrade: undefined, createFirstGrade: true })
  })
})
