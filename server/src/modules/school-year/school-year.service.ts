import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { RedisService } from '../../infrastructure/redis/redis.service'
import type { AuthUser } from '../../common/types/jwt-payload'
import {
  DEFAULT_LAST_GRADE,
  MAX_GRADE,
  MIN_GRADE,
  PlanError,
  buildPlan,
  fingerprintOf,
  nextClassName,
  parseGradeName,
  shiftGradeLabel,
  type ClassChange,
  type Plan,
  type PlanGroup,
} from './school-year.plan'
import { isTransitionOpen } from './school-year.season'

/** Если перевод уже делали за последние столько дней, повторный нужно подтвердить отдельно. */
export const ALREADY_DONE_DAYS = 200
const AUDIT_ENTITY = 'SchoolYearTransition'

export interface TransitionInput {
  lastGrade: number
  createFirstGrade: boolean
  repeatStudentIds: string[]
  /** Ручные правки: другое название класса, «выпуск» или «не меняется». */
  changes?: ClassChange[]
  fingerprint: string
  acknowledgeRepeat?: boolean
}

export interface PreviewInput {
  lastGrade?: number
  createFirstGrade?: boolean
  repeatStudentIds?: string[]
  changes?: ClassChange[]
}

export interface TransitionResult {
  promotedClasses: number
  graduatedClasses: number
  graduatedStudents: number
  repeatedStudents: number
  createdClasses: Array<{ id: string; name: string }>
}

type Db = Prisma.TransactionClient | PrismaService

/**
 * Перевод школы на новый учебный год: просмотр (ничего не меняет) и применение (одной транзакцией).
 * Правила перевода — в `school-year.plan.ts`.
 */
@Injectable()
export class SchoolYearService {
  private readonly logger = new Logger(SchoolYearService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async preview(user: AuthUser, opts: PreviewInput) {
    const kg = this.requireSchool(user)
    const lastGrade = this.checkLastGrade(opts.lastGrade ?? DEFAULT_LAST_GRADE)
    const createFirstGrade = opts.createFirstGrade ?? true

    const groups = await this.loadGroups(this.prisma, kg)
    const plan = this.plan(groups, {
      lastGrade,
      createFirstGrade,
      repeatStudentIds: opts.repeatStudentIds ?? [],
      changes: opts.changes,
    })
    const last = await this.lastRun(kg)

    const promoted = plan.classes.filter((c) => c.action === 'PROMOTE')
    const graduating = plan.classes.filter((c) => c.action === 'GRADUATE')
    return {
      fingerprint: fingerprintOf(groups),
      lastGrade,
      createFirstGrade,
      /** Когда перевод уже делали (если делали недавно) — тогда повтор нужно подтвердить. */
      alreadyDoneAt: last ? last.toISOString() : null,
      /** Перевод можно выполнить только в сезон (с 15 августа по 30 сентября); просмотр — всегда. */
      applyOpen: isTransitionOpen(),
      classes: plan.classes,
      newClasses: plan.newClasses,
      repeaters: plan.repeaters,
      totals: {
        promotedClasses: promoted.length,
        promotedStudents: promoted.reduce((n, c) => n + c.students.length, 0),
        graduatedClasses: graduating.length,
        graduatedStudents: graduating.reduce((n, c) => n + c.students.length, 0),
        keptClasses: plan.classes.length - promoted.length - graduating.length,
      },
    }
  }

  async apply(user: AuthUser, input: TransitionInput): Promise<TransitionResult> {
    const kg = this.requireSchool(user)
    if (!isTransitionOpen()) {
      throw new ConflictException({
        message: 'Перевод на новый учебный год доступен только с 15 августа по 30 сентября',
        code: 'OUT_OF_SEASON',
      })
    }
    const lastGrade = this.checkLastGrade(input.lastGrade)

    const last = await this.lastRun(kg)
    if (last && !input.acknowledgeRepeat) {
      throw new ConflictException({
        message: 'Перевод на новый учебный год уже выполнялся. Повторный перевод сдвинет классы ещё на год.',
        code: 'ALREADY_DONE',
        doneAt: last.toISOString(),
      })
    }

    const now = new Date()
    const result = await this.prisma.$transaction(
      async (tx) => {
        // Два нажатия подряд (или два администратора) не должны сдвинуть классы дважды.
        await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${'school-year:' + kg}))) AS l`

        const groups = await this.loadGroups(tx, kg)
        if (fingerprintOf(groups) !== input.fingerprint) {
          throw new ConflictException({
            message: 'Состав классов изменился с момента просмотра. Обновите просмотр и проверьте перевод ещё раз.',
            code: 'STALE_PREVIEW',
          })
        }

        const plan = this.plan(groups, {
          lastGrade,
          createFirstGrade: input.createFirstGrade,
          repeatStudentIds: input.repeatStudentIds,
          changes: input.changes,
        })
        return this.run(tx, kg, user, plan, groups, now, lastGrade, input)
      },
      { timeout: 120_000, maxWait: 15_000 },
    )

    await this.invalidateCaches(kg, result.touchedGroupIds)
    this.logger.log(
      `[school-year] school=${kg} user=${user.sub} переведено классов=${result.summary.promotedClasses} ` +
        `выпущено учеников=${result.summary.graduatedStudents} остались=${result.summary.repeatedStudents}`,
    )
    return result.summary
  }

  // -------------------------------------------------------

  private async run(
    tx: Prisma.TransactionClient,
    kg: string,
    user: AuthUser,
    plan: Plan,
    groups: PlanGroup[],
    now: Date,
    lastGrade: number,
    input: TransitionInput,
  ) {
    const groupById = new Map(groups.map((g) => [g.id, g]))
    const touched = new Set<string>()

    // 1. Новые классы (пустые): для первоклассников и для тех, кому «своего» класса не нашлось.
    const baseIds = Array.from(new Set(plan.newClasses.map((n) => n.basedOnGroupId)))
    const bases = baseIds.length
      ? await tx.group.findMany({
          where: { id: { in: baseIds }, kindergartenId: kg },
          select: {
            id: true,
            ageRange: true,
            capacity: true,
            color: true,
            monthlyFee: true,
            fixedMonthlyExpense: true,
          },
        })
      : []
    const baseById = new Map(bases.map((b) => [b.id, b]))
    const createdByName = new Map<string, { id: string; name: string }>()
    for (const nc of plan.newClasses) {
      const base = baseById.get(nc.basedOnGroupId)
      const g = await tx.group.create({
        data: {
          name: nc.name,
          ageRange: base?.ageRange ?? '',
          capacity: base?.capacity ?? 20,
          color: base?.color ?? '#6366f1',
          monthlyFee: base?.monthlyFee ?? 0,
          fixedMonthlyExpense: base?.fixedMonthlyExpense ?? 0,
          kindergartenId: kg,
          isActive: true,
        },
        select: { id: true, name: true },
      })
      createdByName.set(nc.name.trim().toLowerCase(), g)
      touched.add(g.id)
    }

    // 2. Оставленные на второй год — в «свой» класс. Делаем до выпуска и переименования,
    //    пока классы ещё называются по-старому: переезд идёт по id, не по названию.
    const byTarget = new Map<string, string[]>()
    for (const r of plan.repeaters) {
      const toId = r.toGroupId ?? createdByName.get(r.toName.trim().toLowerCase())?.id
      if (!toId) throw new BadRequestException('Не удалось определить класс для ученика, оставленного на второй год')
      const list = byTarget.get(toId) ?? []
      list.push(r.studentId)
      byTarget.set(toId, list)
      touched.add(r.fromGroupId)
      touched.add(toId)
    }
    for (const [toId, ids] of byTarget) {
      await tx.student.updateMany({
        where: { id: { in: ids }, kindergartenId: kg },
        data: { groupId: toId },
      })
    }

    // 3. Выпуск: ученики последней параллели становятся «выпустившимися», класс скрывается.
    let graduatedStudents = 0
    if (plan.graduatingGroupIds.length) {
      const r = await tx.student.updateMany({
        where: {
          groupId: { in: plan.graduatingGroupIds },
          kindergartenId: kg,
          status: { in: ['ACTIVE', 'ON_HOLD'] },
        },
        data: { status: 'ARCHIVED', archivedAt: now },
      })
      graduatedStudents = r.count
      for (const c of plan.classes.filter((x) => x.action === 'GRADUATE')) {
        // Скрытый класс получает пометку «(выпуск 2026)»: иначе рядом с новым «11А» было бы два одинаковых.
        await tx.group.update({
          where: { id: c.id },
          data: { isActive: false, name: `${c.name} (выпуск ${now.getFullYear()})` },
        })
        touched.add(c.id)
      }
    }

    // 4. Переименование: «1А» → «2А». Ученики, учитель и вся история остаются в классе.
    const renamed: Array<{ id: string; from: string; to: string }> = []
    for (const c of plan.classes.filter((x) => x.action === 'PROMOTE' && x.newName)) {
      const g = groupById.get(c.id)
      // Обычный случай — «следующий по порядку»: цифра и буква сдвигаются как раньше.
      // Если директор дал своё название, цифру берём из него (а метку — само название).
      const isDefault = c.newName!.trim().toLowerCase() === (nextClassName(c.name) ?? '').toLowerCase()
      const customGrade = parseGradeName(c.newName!)?.grade
      await tx.group.update({
        where: { id: c.id },
        data: {
          name: c.newName!,
          ...(g?.gradeNumber != null
            ? { gradeNumber: isDefault ? g.gradeNumber + 1 : (customGrade ?? g.gradeNumber) }
            : {}),
          ...(g?.gradeLabel
            ? { gradeLabel: isDefault ? (shiftGradeLabel(g.gradeLabel) ?? g.gradeLabel) : c.newName! }
            : {}),
        },
      })
      renamed.push({ id: c.id, from: c.name, to: c.newName! })
      touched.add(c.id)
    }

    // 5. След в журнале: по нему можно вручную вернуть всё как было (пароли и ФИО не пишем).
    await tx.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'UPDATE',
        entity: AUDIT_ENTITY,
        entityId: kg,
        diff: {
          lastGrade,
          createFirstGrade: input.createFirstGrade,
          acknowledgedRepeat: !!input.acknowledgeRepeat,
          renamed,
          graduated: plan.classes
            .filter((c) => c.action === 'GRADUATE')
            .map((c) => ({ groupId: c.id, name: c.name, studentIds: c.students.map((s) => s.id) })),
          repeated: plan.repeaters.map((r) => ({
            studentId: r.studentId,
            fromGroupId: r.fromGroupId,
            toGroupId: r.toGroupId ?? createdByName.get(r.toName.trim().toLowerCase())?.id ?? null,
          })),
          created: Array.from(createdByName.values()),
        },
      },
    })

    return {
      touchedGroupIds: Array.from(touched),
      summary: {
        promotedClasses: renamed.length,
        graduatedClasses: plan.graduatingGroupIds.length,
        graduatedStudents,
        repeatedStudents: plan.repeaters.length,
        createdClasses: Array.from(createdByName.values()),
      } satisfies TransitionResult,
    }
  }

  /** Строит план; ошибки правил (дубль названия, чужой ученик) возвращаем как 400 с понятным текстом. */
  private plan(groups: PlanGroup[], options: Parameters<typeof buildPlan>[1]): Plan {
    try {
      return buildPlan(groups, options)
    } catch (err) {
      if (err instanceof PlanError) throw new BadRequestException(err.message)
      throw err
    }
  }

  private requireSchool(user: AuthUser): string {
    if (user.role !== 'ADMIN' && user.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Перевести школу на новый год может только администратор')
    }
    if (!user.kindergartenId) {
      throw new ForbiddenException('Выберите школу: у глобального администратора нет своих классов')
    }
    return user.kindergartenId
  }

  private checkLastGrade(n: number): number {
    if (!Number.isInteger(n) || n < MIN_GRADE || n > MAX_GRADE) {
      throw new BadRequestException(`Последний класс школы — число от ${MIN_GRADE} до ${MAX_GRADE}`)
    }
    return n
  }

  /** Работающие классы школы с учениками (выпущенные и отчисленные не нужны). */
  private async loadGroups(db: Db, kg: string): Promise<PlanGroup[]> {
    const rows = await db.group.findMany({
      where: { kindergartenId: kg, isActive: true },
      orderBy: [{ name: 'asc' }],
      select: {
        id: true,
        name: true,
        gradeNumber: true,
        gradeLabel: true,
        students: {
          where: { status: { in: ['ACTIVE', 'ON_HOLD'] } },
          select: { id: true, firstName: true, lastName: true, middleName: true, status: true },
          orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
        },
      },
    })
    return rows as PlanGroup[]
  }

  private async lastRun(kg: string): Promise<Date | null> {
    const since = new Date(Date.now() - ALREADY_DONE_DAYS * 24 * 60 * 60 * 1000)
    const row = await this.prisma.auditLog.findFirst({
      where: { entity: AUDIT_ENTITY, entityId: kg, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })
    return row?.createdAt ?? null
  }

  /** Сводки (панель, финансы, аналитика) кэшируются — после перевода они устарели. */
  private async invalidateCaches(kg: string, groupIds: string[]) {
    try {
      await Promise.all([
        this.redis.delByPattern(`analytics:dashboard:${kg}:*`),
        this.redis.delByPattern(`analytics:profitability:${kg}:*`),
        this.redis.delByPattern(`analytics:trend:${kg}:*`),
        this.redis.delByPattern(`finance:global:${kg}:*`),
        ...groupIds.flatMap((id) => [
          this.redis.delByPattern(`finance:group:${id}:*`),
          this.redis.delByPattern(`analytics:group:${id}:*`),
        ]),
      ])
    } catch (err) {
      this.logger.warn(`[school-year] кэш не сброшен: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
