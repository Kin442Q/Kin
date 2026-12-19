import { http } from './http'

export type GradeType =
  | 'CLASSWORK'
  | 'HOMEWORK'
  | 'CONTROL'
  | 'EXAM'
  | 'PROJECT'
  | 'OTHER'

export interface SubjectDto {
  id: string
  name: string
  color: string
}

export type TermType = 'QUARTER' | 'TRIMESTER' | 'SEMESTER'
export interface TermDto {
  id: string
  name: string
  type: TermType
  startDate: string
  endDate: string
}

export interface GradeDto {
  id: string
  studentId: string
  subjectId: string
  value: number
  type: GradeType
  /** Изложение: две оценки, из которых получен итог; пусто — обычная оценка. */
  essayParts?: number[]
  date: string
  comment: string | null
  authorId: string
  subject?: { id: string; name: string; color: string }
  student?: { id: string; firstName: string; lastName: string }
  author?: { id: string; fullName: string }
  createdAt: string
}

export interface HomeworkDto {
  id: string
  subjectId: string
  groupId: string
  title: string
  description: string | null
  dueDate: string
  attachments: string[]
  authorId: string
  subject?: { id: string; name: string; color: string }
  group?: { id: string; name: string }
  createdAt: string
  /** Сколько учеников класса сдали это ДЗ (есть в списке для сотрудников). */
  stats?: HomeworkStats
}

export interface HomeworkStats {
  /** Учеников в классе. */
  total: number
  /** Отметили «сделал» или получили вердикт учителя «выполнено / частично». */
  submitted: number
  /** Отметили сами, учитель ещё не проверил. */
  toCheck: number
}

export interface GradeStatsRow {
  subjectId: string
  name: string
  color: string
  count: number
  sum: number
  average: number
}

export const schoolApi = {
  // Terms
  listTerms: () => http.get<TermDto[]>('/v1/terms').then((r) => r.data),
  currentTerm: () =>
    http.get<TermDto | null>('/v1/terms/current').then((r) => r.data),

  // Subjects
  listSubjects: () =>
    http.get<SubjectDto[]>('/v1/subjects').then((r) => r.data),
  createSubject: (dto: { name: string; color?: string }) =>
    http.post<SubjectDto>('/v1/subjects', dto).then((r) => r.data),
  updateSubject: (id: string, dto: { name?: string; color?: string }) =>
    http.patch<SubjectDto>(`/v1/subjects/${id}`, dto).then((r) => r.data),
  deleteSubject: (id: string) =>
    http.delete(`/v1/subjects/${id}`).then((r) => r.data),

  // Grades
  listGrades: (params: {
    studentId?: string
    subjectId?: string
    from?: string
    to?: string
  } = {}) => http.get<GradeDto[]>('/v1/grades', { params }).then((r) => r.data),
  createGrade: (dto: {
    studentId: string
    subjectId: string
    value?: number
    type?: GradeType
    /** Изложение: две оценки вместо value — итог считает сервер. */
    essayParts?: number[]
    date: string
    comment?: string
  }) => http.post<GradeDto>('/v1/grades', dto).then((r) => r.data),
  deleteGrade: (id: string) =>
    http.delete(`/v1/grades/${id}`).then((r) => r.data),
  gradeStats: (studentId: string) =>
    http
      .get<GradeStatsRow[]>(`/v1/grades/stats/${studentId}`)
      .then((r) => r.data),

  // Homework
  listHomework: (params: {
    groupId?: string
    subjectId?: string
    from?: string
    to?: string
  } = {}) =>
    http.get<HomeworkDto[]>('/v1/homework', { params }).then((r) => r.data),
  createHomework: (dto: {
    subjectId: string
    groupId: string
    title: string
    description?: string
    dueDate: string
    attachments?: string[]
  }) => http.post<HomeworkDto>('/v1/homework', dto).then((r) => r.data),
  updateHomework: (
    id: string,
    dto: {
      title?: string
      description?: string
      dueDate?: string
      attachments?: string[]
    },
  ) => http.patch<HomeworkDto>(`/v1/homework/${id}`, dto).then((r) => r.data),
  deleteHomework: (id: string) =>
    http.delete(`/v1/homework/${id}`).then((r) => r.data),
}
