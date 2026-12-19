import { localizeCopy } from '../i18n/uiText'
import { http } from './http'
import type { StudentTermReport } from './termGradesApi'
import type { AttendanceDay } from './parentApi'

/* ============================================================
   Статусы ДЗ, кабинет ученика, доступ учеников, классный руководитель.
   Ответы бэкенда распаковываются интерцептором http — здесь сразу данные.
   ============================================================ */

export type SubmissionStatus = 'SUBMITTED' | 'DONE' | 'PARTIAL' | 'NOT_DONE'
/** Что выставляет учитель («сделал» от ученика — SUBMITTED — только сам ученик). */
export type StaffStatus = 'DONE' | 'PARTIAL' | 'NOT_DONE'
export type NoticeTemplate = 'NOT_DONE' | 'PARTIAL' | 'REMINDER'

export const STATUS_LABEL: Record<SubmissionStatus, string> = localizeCopy({
  SUBMITTED: 'Ученик отметил «сделал»',
  DONE: 'Выполнено',
  PARTIAL: 'Частично',
  NOT_DONE: 'Не выполнено',
})

export const STATUS_COLOR: Record<SubmissionStatus, string> = {
  SUBMITTED: 'blue',
  DONE: 'green',
  PARTIAL: 'orange',
  NOT_DONE: 'red',
}

// ─── Статусы ДЗ (сотрудники) ──────────────────────────────────

export interface RosterStudent {
  id: string
  firstName: string
  lastName: string
  photoUrl: string | null
  gender: 'MALE' | 'FEMALE'
}

export interface RosterRow {
  student: RosterStudent
  status: SubmissionStatus | null
  comment: string | null
  markedAt: string | null
  parentsCount: number
}

export interface HomeworkRoster {
  homework: {
    id: string
    title: string
    description: string | null
    dueDate: string
    subject: { id: string; name: string; color: string }
    group: { id: string; name: string }
  }
  students: RosterRow[]
  summary: {
    total: number
    done: number
    partial: number
    notDone: number
    submitted: number
    unmarked: number
  }
}

export interface NotifyResult {
  notified: number
  sent: number
  skipped: Array<{ studentId: string; reason: 'NO_PARENTS' }>
}

export const homeworkStatusApi = {
  roster: (homeworkId: string) =>
    http.get<HomeworkRoster>(`/v1/homework/${homeworkId}/submissions`).then((r) => r.data),

  /** status: null — снять отметку. comment не передан — комментарий не меняется. */
  setStatuses: (
    homeworkId: string,
    items: Array<{ studentId: string; status: StaffStatus | null; comment?: string }>,
  ) =>
    http.put<HomeworkRoster>(`/v1/homework/${homeworkId}/submissions`, { items }).then((r) => r.data),

  notifyParents: (
    homeworkId: string,
    body: { studentIds: string[]; template?: NoticeTemplate; note?: string },
  ) =>
    http.post<NotifyResult>(`/v1/homework/${homeworkId}/notify-parents`, body).then((r) => r.data),
}

// ─── Кабинет ученика ──────────────────────────────────────────

export interface StudentProfile {
  id: string
  firstName: string
  lastName: string
  middleName: string | null
  photoUrl: string | null
  group: { id: string; name: string }
  homeroomTeacher: { id: string; fullName: string } | null
}

export interface StudentHomework {
  id: string
  title: string
  description: string | null
  dueDate: string
  subject: { id: string; name: string; color: string }
  submission: { status: SubmissionStatus; comment: string | null; updatedAt: string } | null
}

export interface StudentGrade {
  id: string
  value: number
  type: string
  /** Изложение: две оценки, из которых получен итог. */
  essayParts?: number[]
  date: string
  comment: string | null
  subject: { id: string; name: string; color: string }
}

export interface StudentGrades {
  items: StudentGrade[]
  averages: Array<{ subject: { id: string; name: string; color: string }; count: number; average: number }>
}

export interface StudentLesson {
  id: string
  dayOfWeek: number
  startTime: string
  endTime: string
  activity: string
  room: string | null
  subject: { id: string; name: string; color: string } | null
}

export const studentApi = {
  me: () => http.get<StudentProfile>('/v1/student/me').then((r) => r.data),
  homework: (params?: { from?: string; to?: string }) =>
    http.get<StudentHomework[]>('/v1/student/homework', { params }).then((r) => r.data),
  setSubmitted: (homeworkId: string, submitted: boolean) =>
    http
      .put<{ status: SubmissionStatus | null }>(`/v1/student/homework/${homeworkId}/submitted`, { submitted })
      .then((r) => r.data),
  grades: () => http.get<StudentGrades>('/v1/student/grades').then((r) => r.data),
  /** Мои пропуски за период. */
  absences: (from: string) =>
    http.get<AttendanceDay[]>('/v1/student/absences', { params: { from } }).then((r) => r.data),
  /** Пропущенные уроки (сам день не пропущен). */
  lessonAbsences: (from: string) =>
    http.get<AttendanceDay[]>('/v1/student/lesson-absences', { params: { from } }).then((r) => r.data),
  /** Итоги четвертей: поставил учитель или расчётные. */
  termGrades: () => http.get<StudentTermReport>('/v1/student/term-grades').then((r) => r.data),
  schedule: () => http.get<StudentLesson[]>('/v1/student/schedule').then((r) => r.data),
}

// ─── Доступ ученика (вход в кабинет по личной ссылке) ────────
// У учеников нет логина и пароля: классный руководитель выдаёт личную ссылку.

export interface StudentAccount {
  id: string
  isActive: boolean
  lastLoginAt: string | null
  /** Личная ссылка входа; null — аккаунт есть, а ссылки нет. */
  link: string | null
  /** Логин для входа вместе с паролем (без служебного домена) */
  login: string | null
  /** Классный руководитель выдал пароль (сам пароль нигде не хранится в открытом виде) */
  passwordIssued: boolean
}

/** Ответ на выдачу пароля: пароль есть только здесь и показывается один раз. */
export type StudentPasswordIssued = StudentAccount & { password: string }

export interface ClassLinkRow {
  studentId: string
  firstName: string
  lastName: string
  lastLoginAt: string | null
  /** null — ссылка ещё не выдана. */
  link: string | null
  login: string | null
  passwordIssued: boolean
}

export interface ClassPasswordRow {
  studentId: string
  firstName: string
  lastName: string
  login: string | null
  passwordIssued: boolean
  /** Есть только у тех, кому пароль выдан сейчас; null — выдан раньше, показать его нельзя. */
  password: string | null
}

export interface ClassPasswords {
  group: { id: string; name: string }
  students: ClassPasswordRow[]
}

export interface ClassLinks {
  group: { id: string; name: string }
  students: ClassLinkRow[]
}

export const studentAccountApi = {
  /** null — доступа нет. */
  get: (studentId: string) =>
    http.get<StudentAccount | null>(`/v1/students/${studentId}/account`).then((r) => r.data),
  /** Выдать ссылку (аккаунт создаётся, если его нет). Повторный вызов вернёт ту же ссылку. */
  issue: (studentId: string) =>
    http.post<StudentAccount>(`/v1/students/${studentId}/account`).then((r) => r.data),
  /** Новая ссылка: старая сразу перестаёт работать. */
  regenerate: (studentId: string) =>
    http.post<StudentAccount>(`/v1/students/${studentId}/account/regenerate-link`).then((r) => r.data),
  /** Отключить доступ: аккаунт удаляется, ученик и его данные остаются. */
  remove: (studentId: string) => http.delete(`/v1/students/${studentId}/account`),

  /** Логин и пароль (пароль создаёт система и показывает один раз). */
  issuePassword: (studentId: string) =>
    http.post<StudentPasswordIssued>(`/v1/students/${studentId}/account/password`).then((r) => r.data),
  /** Забрать пароль: ученик входит только по ссылке. */
  revokePassword: (studentId: string) =>
    http.delete<StudentAccount>(`/v1/students/${studentId}/account/password`).then((r) => r.data),
  /** Логины и пароли всему классу. По умолчанию только тем, у кого пароля ещё нет; onlyMissing=false — заново всем. */
  issueClassPasswords: (groupId: string, onlyMissing = true) =>
    http.post<ClassPasswords>('/v1/students/class-passwords', { groupId, onlyMissing }).then((r) => r.data),

  classLinks: (groupId: string) =>
    http.get<ClassLinks>('/v1/students/links', { params: { groupId } }).then((r) => r.data),
  issueClassLinks: (groupId: string) =>
    http.post<ClassLinks>('/v1/students/links/issue', { groupId }).then((r) => r.data),
}

export interface BulkDeleteStudentsResult {
  deleted: number
  /** Кого не удалось удалить и почему (чужой или уже удалённый ученик, сбой). */
  failed: Array<{ id: string; reason: string }>
}

/** Столько id сервер принимает за один запрос. */
export const BULK_DELETE_LIMIT = 1000

/**
 * Пакетное удаление учеников (только администратор школы). Необратимо.
 * Сервер берёт до 1000 за запрос, поэтому больший список уходит несколькими запросами подряд;
 * если очередной запрос упал, всё, что в нём не удалено, попадает в `failed`, а уже удалённое не теряется.
 */
export const studentsBulkApi = {
  remove: async (ids: string[]): Promise<BulkDeleteStudentsResult> => {
    const total: BulkDeleteStudentsResult = { deleted: 0, failed: [] }
    for (let i = 0; i < ids.length; i += BULK_DELETE_LIMIT) {
      const part = ids.slice(i, i + BULK_DELETE_LIMIT)
      try {
        const r = await http.post<BulkDeleteStudentsResult>('/v1/students/bulk-delete', { ids: part })
        total.deleted += r.data.deleted
        total.failed.push(...r.data.failed)
      } catch (e: any) {
        if (i === 0) throw e
        const reason = e?.response?.data?.message || e?.message || 'Не удалось удалить'
        total.failed.push(...ids.slice(i).map((id) => ({ id, reason: String(reason) })))
        break
      }
    }
    return total
  },
}

// ─── Классный руководитель ────────────────────────────────────

export interface HomeroomClass {
  id: string
  name: string
  homeroomTeacher: { id: string; fullName: string } | null
  studentsCount: number
}

export interface HomeroomRow {
  student: { id: string; firstName: string; lastName: string; photoUrl: string | null }
  homework: {
    total: number
    done: number
    partial: number
    notDone: number
    submitted: number
    unmarked: number
  } | null
  attendance: { present: number; absent: number; sick: number; vacation: number } | null
  grades: { count: number; average: number | null } | null
  parentsCount: number
}

export interface HomeroomOverview {
  group: { id: string; name: string }
  days: number
  from: string
  to: string
  sections: { homework: boolean; attendance: boolean; grades: boolean }
  homeworkCount: number
  students: HomeroomRow[]
}

export const homeroomApi = {
  mine: () => http.get<HomeroomClass[]>('/v1/homeroom/mine').then((r) => r.data),
  overview: (groupId: string, days = 14) =>
    http.get<HomeroomOverview>(`/v1/homeroom/${groupId}/overview`, { params: { days } }).then((r) => r.data),
  notify: (groupId: string, body: { studentIds: string[]; text: string }) =>
    http.post<NotifyResult>(`/v1/homeroom/${groupId}/notify`, body).then((r) => r.data),
}
