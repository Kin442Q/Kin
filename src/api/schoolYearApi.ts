import { http } from './http'

/* ============================================================
   Перевод школы на новый учебный год: просмотр (ничего не меняет) и применение.
   Класс переименовывается («1А» → «2А»), последняя параллель выпускается.
   Директор может поправить результат: другое название класса, «выпуск» или «не меняется».
   Правила — на сервере (server/src/modules/school-year).
   ============================================================ */

/** PROMOTE — переходит на год вперёд, GRADUATE — выпускается, KEEP — не меняется. */
export type ClassAction = 'PROMOTE' | 'GRADUATE' | 'KEEP'

export interface TransitionStudent {
  id: string
  name: string
  status: 'ACTIVE' | 'ON_HOLD' | 'ARCHIVED'
}

export interface TransitionClass {
  id: string
  name: string
  grade: number | null
  action: ClassAction
  /** Новое название при переводе; у выпускаемых и неизменяемых классов — null. */
  newName: string | null
  students: TransitionStudent[]
}

export interface TransitionRepeater {
  studentId: string
  fromGroupId: string
  /** Существующий класс, в который перейдёт ученик, или null, если для него создаётся пустой класс. */
  toGroupId: string | null
  toName: string
}

export interface TransitionPreview {
  /** Отпечаток состава классов: нужен при применении, чтобы не применить устаревший просмотр. */
  fingerprint: string
  lastGrade: number
  createFirstGrade: boolean
  /** Когда перевод уже делали (если недавно) — тогда повтор нужно подтвердить отдельно. */
  alreadyDoneAt: string | null
  /** Перевод можно выполнить только с 15 августа по 30 сентября; просмотр открыт всегда. */
  applyOpen: boolean
  classes: TransitionClass[]
  /** Пустые классы, которые будут созданы (для первоклассников и для оставленных на второй год). */
  newClasses: Array<{ name: string; basedOnGroupId: string; reason: 'FIRST_GRADE' | 'REPEAT' }>
  repeaters: TransitionRepeater[]
  totals: {
    promotedClasses: number
    promotedStudents: number
    graduatedClasses: number
    graduatedStudents: number
    keptClasses: number
  }
}

/** Ручная правка одного класса поверх предложения системы. */
export interface ClassChange {
  groupId: string
  action: ClassAction
  /** Новое название при action = PROMOTE; пусто — следующий по порядку («1А» → «2А»). */
  newName?: string
}

export interface PreviewBody {
  lastGrade: number
  createFirstGrade: boolean
  repeatStudentIds?: string[]
  changes?: ClassChange[]
}

export interface TransitionBody {
  lastGrade: number
  createFirstGrade: boolean
  /** Ученики, которые остаются в той же параллели (повторное обучение). */
  repeatStudentIds: string[]
  changes?: ClassChange[]
  fingerprint: string
  confirm: true
  acknowledgeRepeat?: boolean
}

export interface TransitionResult {
  promotedClasses: number
  graduatedClasses: number
  graduatedStudents: number
  repeatedStudents: number
  createdClasses: Array<{ id: string; name: string }>
}

/** Код ошибки из ответа сервера: устаревший просмотр, повторный перевод без подтверждения или не сезон. */
export type TransitionErrorCode = 'STALE_PREVIEW' | 'ALREADY_DONE' | 'OUT_OF_SEASON'

export const schoolYearApi = {
  /** Просмотр с учётом правок: ничего не меняет, возвращает итог так, как он будет после перевода. */
  preview: (body: PreviewBody) =>
    http.post<TransitionPreview>('/v1/school-year/transition/preview', body).then((r) => r.data),

  apply: (body: TransitionBody) =>
    http.post<TransitionResult>('/v1/school-year/transition', body).then((r) => r.data),
}
