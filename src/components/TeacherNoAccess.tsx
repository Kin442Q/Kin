import { Lock } from 'lucide-react'

import { SproutCard, SproutEmpty } from './sprout'
import { useTenantStatus } from '../hooks/useTenantSync'
import { useAuthStore } from '../store/authStore'
import { useDataStore } from '../store/dataStore'
import { uiText } from '../i18n/uiText'

export function useIsTeacher(): boolean {
  const role = useAuthStore((s) => s.user?.role)
  return role === 'TEACHER' || role === 'teacher'
}

/**
 * Учитель, которому не открыт ни один класс. Пока список классов не пришёл с сервера,
 * пустота ничего не значит — тогда false.
 */
export function useTeacherWithoutClasses(): boolean {
  const userId = useAuthStore((s) => s.user?.id)
  const isTeacher = useIsTeacher()
  const count = useDataStore((s) => s.groups.length)
  const loadedFor = useTenantStatus((s) => s.groupsFor)
  return isTeacher && count === 0 && !!userId && loadedFor === userId
}

/** Что показать учителю вместо пустых списков: чего ему не открыли и кого попросить. */
export default function TeacherNoAccess({ missing }: { missing: 'classes' | 'subjects' }) {
  return (
    <SproutCard>
      <SproutEmpty
        icon={<Lock size={28} strokeWidth={1.8} />}
        title={
          missing === 'classes'
            ? uiText("Вам пока не открыт ни один класс")
            : uiText("Вам пока не открыт ни один предмет")
        }
        description={uiText("Попросите директора открыть доступ в разделе «Доступ учителей», затем обновите страницу.")}
        minHeight={240}
      />
    </SproutCard>
  )
}
