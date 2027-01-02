import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'

import { PrismaService } from '../../infrastructure/prisma/prisma.service'
import { ClassAccessService } from '../class-access/class-access.service'
import type { AuthUser } from '../../common/types/jwt-payload'
import {
  defaultQuarterDates,
  ensureQuarters,
  pickQuarters,
  QUARTER_NUMBERS,
  schoolToday,
  schoolYearOf,
} from '../terms/quarters'
import { calculatePeriodGrade, calculateTermGrade, resolveTermGrade } from './term-grade-calc'
import { scaleMaxOf } from './term-grade-report'

export interface StudentTermGradeKey {
  termId: string
  subjectId: string
  studentId: string
}

export interface YearMark {
  studentId: string
  /** 1–4 */
  quarter: number
  /** null — убрать оценку учителя (снова действует расчёт). */
  value: number | null
}

const SET_BY = { select: { id: true, fullName: true } }

/**
 * Итоги четвертей для сотрудников: журнал видит расчёт и оценку учителя по каждому ученику класса.
 * Ставит и сбрасывает итог только учитель — по своим классам и выданным ему предметам (как обычные
 * оценки). Расчёт никогда ничего не пишет в базу, поэтому не может затереть оценку учителя.
 */
@Injectable()
export class TermGradesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ClassAccessService,
  ) {}

  /** Период и предмет одной школы, доступной пользователю. */
  private async loadContext(user: AuthUser, termId: string, subjectId: string) {
    const [term, subject] = await Promise.all([
      this.prisma.term.findUnique({ where: { id: termId } }),
      this.prisma.subject.findUnique({ where: { id: subjectId }, select: { id: true, kindergartenId: true } }),
    ])
    if (!term) throw new NotFoundException('Период не найден')
    if (!subject) throw new NotFoundException('Предмет не найден')
    if (
      term.kindergartenId !== subject.kindergartenId ||
      (user.kindergartenId && term.kindergartenId !== user.kindergartenId)
    ) {
      throw new ForbiddenException('Объект из другого учреждения')
    }
    return { term, subject }
  }

  /** Учитель работает только с предметами, которые ему выдали. Админу проверка не нужна. */
  private async assertTeacherSubject(user: AuthUser, subjectId: string) {
    if (user.role !== 'TEACHER') return
    const own = await this.prisma.subject.findFirst({
      where: { id: subjectId, teachers: { some: { id: user.sub } } },
      select: { id: true },
    })
    if (!own) {
      throw new ForbiddenException('Этот предмет вам не выдан. Попросите администратора открыть доступ.')
    }
  }

  /** Расчёт и оценка учителя по списку учеников. */
  private async views(
    term: { id: string; startDate: Date; endDate: Date; kindergartenId: string | null },
    subjectId: string,
    studentIds: string[],
  ) {
    const [scaleMax, grades, manual] = await Promise.all([
      scaleMaxOf(this.prisma, term.kindergartenId),
      this.prisma.grade.findMany({
        where: { subjectId, studentId: { in: studentIds }, date: { gte: term.startDate, lte: term.endDate } },
        select: { studentId: true, value: true, date: true },
      }),
      this.prisma.termGrade.findMany({
        where: { termId: term.id, subjectId, studentId: { in: studentIds } },
        select: { studentId: true, value: true, setAt: true, setBy: SET_BY },
      }),
    ])
    const gradesBy = new Map<string, typeof grades>()
    for (const g of grades) {
      const list = gradesBy.get(g.studentId) ?? []
      list.push(g)
      gradesBy.set(g.studentId, list)
    }
    const manualBy = new Map(manual.map((m) => [m.studentId, m]))
    return {
      scaleMax,
      items: studentIds.map((studentId) => ({
        studentId,
        ...resolveTermGrade(manualBy.get(studentId), calculateTermGrade(gradesBy.get(studentId) ?? [], scaleMax)),
      })),
    }
  }

  /** Итоги класса по предмету за период. */
  async list(user: AuthUser, params: { termId: string; subjectId: string; groupId: string }) {
    const [{ term }, group] = await Promise.all([
      this.loadContext(user, params.termId, params.subjectId),
      this.prisma.group.findUnique({
        where: { id: params.groupId },
        select: { id: true, kindergartenId: true },
      }),
    ])
    if (!group) throw new NotFoundException('Класс не найден')
    await this.access.assertStaffAccess(user, group)
    if (group.kindergartenId !== term.kindergartenId) {
      throw new ForbiddenException('Объект из другого учреждения')
    }
    await this.assertTeacherSubject(user, params.subjectId)

    const students = await this.prisma.student.findMany({
      where: { groupId: group.id },
      select: { id: true },
    })
    return this.views(term, params.subjectId, students.map((s) => s.id))
  }

  /** Может ли этот пользователь ставить итог этому ученику по этому предмету за этот период. */
  private async assertCanWrite(user: AuthUser, key: StudentTermGradeKey) {
    if (user.role !== 'TEACHER') {
      throw new ForbiddenException('Итог четверти ставит только учитель')
    }
    const [{ term }, student] = await Promise.all([
      this.loadContext(user, key.termId, key.subjectId),
      this.prisma.student.findUnique({
        where: { id: key.studentId },
        select: { id: true, groupId: true, kindergartenId: true },
      }),
    ])
    if (!student) throw new NotFoundException('Ученик не найден')
    if (student.kindergartenId !== term.kindergartenId) {
      throw new ForbiddenException('Объект из другого учреждения')
    }
    if (!(await this.access.teacherGroupIds(user)).includes(student.groupId)) {
      throw new ForbiddenException('Ученик не из ваших классов')
    }
    await this.assertTeacherSubject(user, key.subjectId)
    return term
  }

  private async one(
    term: Parameters<TermGradesService['views']>[0],
    key: StudentTermGradeKey,
  ) {
    const { scaleMax, items } = await this.views(term, key.subjectId, [key.studentId])
    return { scaleMax, item: items[0] }
  }

  /** Учитель ставит (или меняет) итог. Дата обновляется при каждом изменении. */
  async set(user: AuthUser, dto: StudentTermGradeKey & { value: number }) {
    const term = await this.assertCanWrite(user, dto)
    const max = await scaleMaxOf(this.prisma, term.kindergartenId)
    if (!Number.isInteger(dto.value) || dto.value < 1 || dto.value > max) {
      throw new BadRequestException(`Оценка по шкале школы: от 1 до ${max}`)
    }
    const mark = { value: dto.value, setById: user.sub, setAt: new Date() }
    const where = { studentId: dto.studentId, subjectId: dto.subjectId, termId: dto.termId }
    await this.prisma.termGrade.upsert({
      where: { studentId_subjectId_termId: where },
      create: { ...where, ...mark },
      update: mark,
    })
    return this.one(term, dto)
  }

  /** Убрать оценку учителя: снова показывается расчётный итог. Повторный сброс — не ошибка. */
  async reset(user: AuthUser, key: StudentTermGradeKey) {
    const term = await this.assertCanWrite(user, key)
    await this.prisma.termGrade.deleteMany({
      where: { studentId: key.studentId, subjectId: key.subjectId, termId: key.termId },
    })
    return this.one(term, key)
  }

  /** Класс и предмет одной школы, доступные пользователю. */
  private async loadClass(user: AuthUser, groupId: string, subjectId: string) {
    const [group, subject] = await Promise.all([
      this.prisma.group.findUnique({ where: { id: groupId }, select: { id: true, kindergartenId: true } }),
      this.prisma.subject.findUnique({ where: { id: subjectId }, select: { id: true, kindergartenId: true } }),
    ])
    if (!group) throw new NotFoundException('Класс не найден')
    if (!subject) throw new NotFoundException('Предмет не найден')
    await this.access.assertStaffAccess(user, group)
    if (!group.kindergartenId || group.kindergartenId !== subject.kindergartenId) {
      throw new ForbiddenException('Объект из другого учреждения')
    }
    await this.assertTeacherSubject(user, subjectId)
    return group.kindergartenId
  }

  /** Итоговые оценки класса за учебный год: четыре четверти, полугодовые (нимсола) и годовая (солона). */
  async year(user: AuthUser, params: { groupId: string; subjectId: string }) {
    const kindergartenId = await this.loadClass(user, params.groupId, params.subjectId)
    const today = schoolToday()
    const schoolYear = schoolYearOf(today)
    const [terms, students, scaleMax] = await Promise.all([
      this.prisma.term.findMany({ where: { kindergartenId, type: 'QUARTER' } }),
      this.prisma.student.findMany({ where: { groupId: params.groupId }, select: { id: true } }),
      scaleMaxOf(this.prisma, kindergartenId),
    ])
    const quarters = pickQuarters(terms, schoolYear)
    const ids = students.map((s) => s.id)
    const views = await Promise.all(quarters.map((q) => (q ? this.views(q, params.subjectId, ids) : null)))

    return {
      scaleMax,
      schoolYear,
      quarters: quarters.map((q, i) => ({
        number: i + 1,
        term: q && { id: q.id, name: q.name, startDate: q.startDate, endDate: q.endDate },
        started: (q ?? defaultQuarterDates(i + 1, schoolYear)).startDate <= today,
        finished: (q ?? defaultQuarterDates(i + 1, schoolYear)).endDate < today,
      })),
      items: ids.map((studentId, row) => {
        const marks = views.map((v) => v?.items[row] ?? null)
        const values = marks.map((m) => m?.value ?? null)
        return {
          studentId,
          quarters: marks,
          half1: calculatePeriodGrade(values.slice(0, 2)),
          half2: calculatePeriodGrade(values.slice(2, 4)),
          year: calculatePeriodGrade(values),
        }
      }),
    }
  }

  /**
   * Учитель ставит итоги четвертей сразу всему классу. Все оценки сохраняются вместе или ни одна.
   * Четверти, которой в школе ещё нет, хватает самой отметки: период создаётся с обычными датами.
   */
  async setYear(user: AuthUser, dto: { groupId: string; subjectId: string; marks: YearMark[] }) {
    if (user.role !== 'TEACHER') throw new ForbiddenException('Итог четверти ставит только учитель')
    const kindergartenId = await this.loadClass(user, dto.groupId, dto.subjectId)
    const [scaleMax, students] = await Promise.all([
      scaleMaxOf(this.prisma, kindergartenId),
      this.prisma.student.findMany({ where: { groupId: dto.groupId }, select: { id: true } }),
    ])
    const inClass = new Set(students.map((s) => s.id))
    const seen = new Set<string>()
    for (const m of dto.marks) {
      if (!inClass.has(m.studentId)) throw new ForbiddenException('Ученик не из этого класса')
      if (m.value !== null && (!Number.isInteger(m.value) || m.value < 1 || m.value > scaleMax)) {
        throw new BadRequestException(`Оценка по шкале школы: от 1 до ${scaleMax}`)
      }
      const key = `${m.studentId}|${m.quarter}`
      if (seen.has(key)) throw new BadRequestException('Одна оценка за четверть указана дважды')
      seen.add(key)
    }

    const today = schoolToday()
    const setAt = new Date()
    await this.prisma.$transaction(async (tx) => {
      const needed = QUARTER_NUMBERS.filter((n) => dto.marks.some((m) => m.quarter === n && m.value !== null))
      const quarters = await ensureQuarters(tx, kindergartenId, schoolYearOf(today), needed)
      for (const n of QUARTER_NUMBERS) {
        const marks = dto.marks.filter((m) => m.quarter === n)
        const term = quarters[n - 1]
        if (marks.length === 0 || !term) continue
        if (term.startDate > today && marks.some((m) => m.value !== null)) {
          throw new BadRequestException(`${n} четверть ещё не началась`)
        }
        const where = { subjectId: dto.subjectId, termId: term.id }
        await tx.termGrade.deleteMany({ where: { ...where, studentId: { in: marks.map((m) => m.studentId) } } })
        await tx.termGrade.createMany({
          data: marks
            .filter((m): m is YearMark & { value: number } => m.value !== null)
            .map((m) => ({ ...where, studentId: m.studentId, value: m.value, setById: user.sub, setAt })),
        })
      }
    })
    return this.year(user, dto)
  }
}
