import { http } from './http'
import type { AttendanceDay, AttendanceDto, AttendanceStatus } from './attendance'
import type { StudentTermReport } from './termGrades'

export interface KidDto {
  id: string
  firstName: string
  lastName: string
  middleName: string | null
  photoUrl: string | null
  birthDate: string
  groupId: string
  group?: {
    id: string
    name: string
    color: string | null
    ageRange: string
  } | null
}

export interface ScheduleItemDto {
  id: string
  groupId: string
  dayOfWeek: number // 1..7 Mon..Sun
  startTime: string // "HH:mm"
  endTime: string
  activity: string
}

export interface PaymentDto {
  id: string
  studentId: string
  month: string // "YYYY-MM"
  amount: string
  paid: boolean
  paidAt: string | null
  method: 'CASH' | 'CARD' | 'TRANSFER' | null
  comment: string | null
}

export interface DiaryTodayDto {
  id: string
  groupId: string
  date: string
  breakfast: string | null
  lunch: string | null
  snack: string | null
  activities: string | null
  note: string | null
}

export interface KidNoteTodayDto {
  id: string
  studentId: string
  date: string
  mood: 'HAPPY' | 'NEUTRAL' | 'SAD' | 'SICK' | null
  napQuality: 'GOOD' | 'NORMAL' | 'POOR' | 'NO_NAP' | null
  note: string | null
  photoUrls: string[]
}

export interface KidTodayDto {
  kid: KidDto
  today: {
    attendance: { status: AttendanceStatus } | null
    schedule: ScheduleItemDto[]
    diary: DiaryTodayDto | null
    kidNote: KidNoteTodayDto | null
  }
  lastPayment: PaymentDto | null
}

export interface ParentGradeDto {
  id: string
  studentId: string
  subjectId: string
  value: number
  type: 'CLASSWORK' | 'HOMEWORK' | 'CONTROL' | 'EXAM' | 'PROJECT' | 'OTHER'
  /** Изложение: две оценки, из которых получен итог. */
  essayParts?: number[]
  date: string
  comment: string | null
  subject?: { id: string; name: string; color: string }
  author?: { id: string; fullName: string }
}

export interface ParentHomeworkDto {
  id: string
  subjectId: string
  groupId: string
  title: string
  description: string | null
  dueDate: string
  attachments: string[]
  subject?: { id: string; name: string; color: string }
}

export interface GradeStatsRow {
  subjectId: string
  name: string
  color: string
  count: number
  sum: number
  average: number
}

export const parentApi = {
  myKids: () =>
    http.get<KidDto[]>('/v1/parent/me/kids').then((r) => r.data),
  today: (kidId: string) =>
    http.get<KidTodayDto>(`/v1/parent/kids/${kidId}/today`).then((r) => r.data),
  schedule: (kidId: string) =>
    http
      .get<ScheduleItemDto[]>(`/v1/parent/kids/${kidId}/schedule`)
      .then((r) => r.data),
  attendance: (kidId: string, from: string, to: string) =>
    http
      .get<AttendanceDto[]>(`/v1/parent/kids/${kidId}/attendance`, {
        params: { from, to },
      })
      .then((r) => r.data),
  /** Пропущенные уроки (сам день не пропущен). */
  lessonAbsences: (kidId: string, from: string, to: string) =>
    http
      .get<AttendanceDay[]>(`/v1/parent/kids/${kidId}/lesson-absences`, {
        params: { from, to },
      })
      .then((r) => r.data),
  payments: (kidId: string) =>
    http
      .get<PaymentDto[]>(`/v1/parent/kids/${kidId}/payments`)
      .then((r) => r.data),
  grades: (kidId: string, from?: string, to?: string) =>
    http
      .get<ParentGradeDto[]>(`/v1/parent/kids/${kidId}/grades`, {
        params: { from, to },
      })
      .then((r) => r.data),
  gradeStats: (kidId: string) =>
    http
      .get<GradeStatsRow[]>(`/v1/parent/kids/${kidId}/grades/stats`)
      .then((r) => r.data),
  homework: (kidId: string) =>
    http
      .get<ParentHomeworkDto[]>(`/v1/parent/kids/${kidId}/homework`)
      .then((r) => r.data),
  /** Итоги четвертей: поставил учитель или расчётные. */
  termGrades: (kidId: string) =>
    http
      .get<StudentTermReport>(`/v1/parent/kids/${kidId}/term-grades`)
      .then((r) => r.data),
}
