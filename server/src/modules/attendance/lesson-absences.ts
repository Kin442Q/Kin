import type { PrismaService } from '../../infrastructure/prisma/prisma.service'

/**
 * Пропущенные уроки ученика — для родителя и самого ученика, свежие сверху.
 * Дни, отмеченные пропуском целиком, не повторяем: они уже есть в списке пропусков дней.
 */
export async function missedLessons(
  prisma: PrismaService,
  studentId: string,
  period: { from?: string; to?: string },
) {
  const date = {
    ...(period.from ? { gte: new Date(period.from) } : {}),
    ...(period.to ? { lte: new Date(period.to) } : {}),
  }
  const lessons = await prisma.lessonAbsence.findMany({
    where: { studentId, date },
    orderBy: { date: 'desc' },
    take: 300,
    select: { date: true, subject: { select: { name: true } } },
  })
  if (!lessons.length) return []

  const wholeDays = await prisma.attendance.findMany({
    where: { studentId, status: { not: 'PRESENT' }, date: { in: lessons.map((l) => l.date) } },
    select: { date: true },
  })
  const covered = new Set(wholeDays.map((a) => a.date.getTime()))
  return lessons
    .filter((l) => !covered.has(l.date.getTime()))
    .map((l) => ({ date: l.date, status: 'ABSENT' as const, subject: l.subject.name }))
}
