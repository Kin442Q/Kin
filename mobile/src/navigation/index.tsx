import { uiText } from '../i18n/uiText'
import { useEffect, useRef } from 'react'
import { AppState } from 'react-native'
import {
  NavigationContainer,
  DefaultTheme,
  createNavigationContainerRef,
  type NavigationState,
} from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import * as Notifications from 'expo-notifications'
import {
  Home,
  Calendar,
  CreditCard,
  User,
  ClipboardCheck,
  LayoutGrid,
  BarChart3,
  BookOpen,
  Brain,
  ClipboardList,
  GraduationCap,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react-native'

import FloatingTabBar from '../components/FloatingTabBar'
import { useAuthStore } from '../store/authStore'
import { hasFeature, type FeatureKey } from '../lib/features'
import { noticeTarget } from '../lib/noticeRoute'
import { setupPush } from '../lib/push'
import { colors } from '../theme/colors'
import { labels } from '../theme/labels'

import LoginScreen from '../screens/LoginScreen'
import TeacherHomeScreen from '../screens/TeacherHomeScreen'
import TeacherAttendanceScreen from '../screens/TeacherAttendanceScreen'
import ParentHomeScreen from '../screens/ParentHomeScreen'
import ParentSchedulePlaceholder from '../screens/ParentSchedulePlaceholder'
import ParentPaymentsPlaceholder from '../screens/ParentPaymentsPlaceholder'
import ProfileScreen from '../screens/ProfileScreen'
import MustChangePasswordScreen from '../screens/MustChangePasswordScreen'
import AdminDashboardScreen from '../screens/AdminDashboardScreen'
import AdminGroupsScreen from '../screens/AdminGroupsScreen'
import AdminPaymentsScreen from '../screens/AdminPaymentsScreen'
import AdminStudentsScreen from '../screens/AdminStudentsScreen'
import AdminExpensesScreen from '../screens/AdminExpensesScreen'
import AdminMeetingsScreen from '../screens/AdminMeetingsScreen'
import TeacherDiaryScreen from '../screens/TeacherDiaryScreen'
import TeacherGradesScreen from '../screens/TeacherGradesScreen'
import TeacherHomeworkScreen from '../screens/TeacherHomeworkScreen'
import ParentGradesScreen from '../screens/ParentGradesScreen'
import ParentChatScreen from '../screens/ParentChatScreen'
import TeacherChatScreen from '../screens/TeacherChatScreen'
import TeacherHomeroomScreen from '../screens/TeacherHomeroomScreen'
import TeacherHomeworkRosterScreen from '../screens/TeacherHomeworkRosterScreen'
import StudentHomeScreen from '../screens/StudentHomeScreen'
import StudentHomeworkScreen from '../screens/StudentHomeworkScreen'
import StudentGradesScreen from '../screens/StudentGradesScreen'
import StudentLearnScreen from '../screens/StudentLearnScreen'
import StudentLibraryScreen from '../screens/StudentLibraryScreen'
import StudentScheduleScreen from '../screens/StudentScheduleScreen'
import StudentQuizzesScreen from '../screens/StudentQuizzesScreen'
import StudentQuizPlayScreen from '../screens/StudentQuizPlayScreen'
import StudentExamScreen from '../screens/StudentExamScreen'
import StudentGamesScreen from '../screens/StudentGamesScreen'
import StudentGameScreen from '../screens/StudentGameScreen'
import StudentMaterialsScreen from '../screens/StudentMaterialsScreen'
import TeacherMaterialsScreen from '../screens/TeacherMaterialsScreen'

import { themedValue } from '../theme/themedStyles'
import { getScheme } from '../theme/colors'
const navTheme = themedValue(() => ({
  ...DefaultTheme,
  dark: getScheme() === 'dark',
  colors: {
    ...DefaultTheme.colors,
    background: colors.bg,
    card: colors.surfaceSolid,
    text: colors.text,
    primary: colors.primary,
    border: colors.borderSoft,
  },
}))

const AuthStack = createNativeStackNavigator()
function AuthNavigator() {
  return (
    <AuthStack.Navigator screenOptions={{ headerShown: false }}>
      <AuthStack.Screen name="Login" component={LoginScreen} />
    </AuthStack.Navigator>
  )
}

const Tab = createBottomTabNavigator()

interface TabConfig {
  name: string
  label: string
  icon: LucideIcon
  component: React.ComponentType
  /** Раздел платформы: вкладка скрыта, если он выключен для учреждения */
  feature?: FeatureKey
  /** Вкладка видна, если включён хотя бы один из разделов */
  anyFeature?: FeatureKey[]
}

type TabRole = 'admin' | 'teacher' | 'parent' | 'student'

function buildTabs(role: TabRole): TabConfig[] {
  const L = labels()
  if (role === 'student') {
    // Ученик: Главная / ДЗ / Оценки / Учёба / Я (5)
    return [
      { name: 'StudentHome', label: uiText("Главная"), icon: Home, component: StudentHomeScreen },
      { name: 'StudentHomework', label: uiText("ДЗ"), icon: ClipboardList, component: StudentHomeworkScreen, feature: 'homework' },
      { name: 'StudentGrades', label: uiText("Оценки"), icon: TrendingUp, component: StudentGradesScreen, feature: 'grades' },
      {
        name: 'StudentLearn',
        label: uiText("Учёба"),
        icon: Brain,
        component: StudentLearnScreen,
        anyFeature: ['library', 'lesson_materials', 'quiz', 'exam_prep', 'games'],
      },
      { name: 'Profile', label: uiText("Я"), icon: User, component: ProfileScreen },
    ]
  }
  if (role === 'admin') {
    return [
      // «Сводка школы»: ученики, посещаемость, классы, на что обратить внимание.
      // Денежные плитки на ней показываются только при включённой «Аналитике».
      { name: 'AdminDashboard', label: uiText("Сводка"), icon: BarChart3, component: AdminDashboardScreen },
      { name: 'AdminGroups', label: L.groups, icon: LayoutGrid, component: AdminGroupsScreen, feature: 'groups' },
      { name: 'AdminPayments', label: uiText("Оплаты"), icon: CreditCard, component: AdminPaymentsScreen, feature: 'payments' },
      { name: 'Profile', label: uiText("Я"), icon: User, component: ProfileScreen },
    ]
  }
  if (role === 'teacher') {
    // Учитель: Кабинет / Отметить / Журнал / ДЗ / Я (5)
    return [
      { name: 'TeacherHome', label: uiText("Кабинет"), icon: LayoutGrid, component: TeacherHomeScreen },
      { name: 'TeacherAttendance', label: uiText("Отметить"), icon: ClipboardCheck, component: TeacherAttendanceScreen, feature: 'attendance' },
      { name: 'TeacherGrades', label: uiText("Журнал"), icon: GraduationCap, component: TeacherGradesScreen, feature: 'grades' },
      { name: 'TeacherHomework', label: uiText("ДЗ"), icon: BookOpen, component: TeacherHomeworkScreen, feature: 'homework' },
      { name: 'Profile', label: uiText("Я"), icon: User, component: ProfileScreen },
    ]
  }
  // Родитель: Главная / Расписание / Оценки / Оплата / Я (5)
  return [
    { name: 'ParentHome', label: uiText("Главная"), icon: Home, component: ParentHomeScreen },
    { name: 'ParentSchedule', label: uiText("Расписание"), icon: Calendar, component: ParentSchedulePlaceholder, feature: 'schedule' },
    { name: 'ParentGrades', label: uiText("Оценки"), icon: GraduationCap, component: ParentGradesScreen, feature: 'grades' },
    { name: 'ParentPay', label: uiText("Оплата"), icon: CreditCard, component: ParentPaymentsPlaceholder, feature: 'payments' },
    { name: 'Profile', label: uiText("Я"), icon: User, component: ProfileScreen },
  ]
}

function MainTabs() {
  const user = useAuthStore((s) => s.user)
  const r = String(user?.role ?? '').toUpperCase()
  const role: TabRole =
    r === 'SUPER_ADMIN' || r === 'ADMIN'
      ? 'admin'
      : r === 'TEACHER'
        ? 'teacher'
        : r === 'STUDENT'
          ? 'student'
          : 'parent'

  // Вкладки выключенных для учреждения разделов не показываем.
  const tabs = buildTabs(role).filter(
    (t) =>
      (!t.feature || hasFeature(user, t.feature)) &&
      (!t.anyFeature || t.anyFeature.some((f) => hasFeature(user, f))),
  )

  // Иконки вкладок для плавающей панели (по имени маршрута).
  const icons = Object.fromEntries(tabs.map((t) => [t.name, t.icon])) as Record<string, LucideIcon>

  return (
    <Tab.Navigator
      screenOptions={{ headerShown: false }}
      tabBar={(p) => <FloatingTabBar {...p} icons={icons} />}
    >
      {tabs.map((t) => (
        <Tab.Screen
          key={t.name}
          name={t.name}
          component={t.component}
          options={{ tabBarLabel: t.label }}
        />
      ))}
    </Tab.Navigator>
  )
}

const RootStack = createNativeStackNavigator()

function MainNavigator() {
  return (
    <RootStack.Navigator screenOptions={{ headerShown: false }}>
      <RootStack.Screen name="Tabs" component={MainTabs} />
      <RootStack.Screen
        name="AdminStudents"
        component={AdminStudentsScreen}
        options={{ presentation: 'card' }}
      />
      <RootStack.Screen
        name="AdminExpenses"
        component={AdminExpensesScreen}
        options={{ presentation: 'card' }}
      />
      <RootStack.Screen
        name="AdminMeetings"
        component={AdminMeetingsScreen}
        options={{ presentation: 'card' }}
      />
      <RootStack.Screen
        name="ParentChat"
        component={ParentChatScreen}
        options={{ presentation: 'card' }}
      />
      <RootStack.Screen
        name="TeacherChat"
        component={TeacherChatScreen}
        options={{ presentation: 'card' }}
      />
      <RootStack.Screen name="TeacherHomeroom" component={TeacherHomeroomScreen} />
      <RootStack.Screen name="TeacherHomeworkRoster" component={TeacherHomeworkRosterScreen} />
      <RootStack.Screen name="StudentLibrary" component={StudentLibraryScreen} />
      <RootStack.Screen name="StudentSchedule" component={StudentScheduleScreen} />
      <RootStack.Screen name="StudentQuizzes" component={StudentQuizzesScreen} />
      <RootStack.Screen name="StudentQuizPlay" component={StudentQuizPlayScreen} />
      <RootStack.Screen name="StudentExam" component={StudentExamScreen} />
      <RootStack.Screen name="StudentGames" component={StudentGamesScreen} />
      <RootStack.Screen name="StudentGame" component={StudentGameScreen} />
      <RootStack.Screen name="StudentMaterials" component={StudentMaterialsScreen} />
      <RootStack.Screen name="TeacherMaterials" component={TeacherMaterialsScreen} />
    </RootStack.Navigator>
  )
}

const navRef = createNavigationContainerRef<any>()

// Смена темы или языка перемонтирует дерево: запоминаем, где был человек, чтобы вернуть его на тот же экран.
let savedNavState: NavigationState | undefined
let savedNavUser: string | undefined
// И уведомление, по которому уже перешли: после перемонтирования телефон отдаёт его снова как «последнее».
let openedResponseId: string | undefined

/**
 * Куда переходить при тапе по уведомлению — по data.kind (таблица в lib/noticeRoute.ts, она же ведёт и по
 * строкам списка «Оповещения»): chat → чат, absence/diary/payment/meeting/notice → главная родителя,
 * grade/homework → оценки родителя или ДЗ учителя.
 */
function handleNotificationTap(response: Notifications.NotificationResponse, role?: string) {
  if (!navRef.isReady()) return
  const target = noticeTarget(response.notification.request.content.data, role)
  if (!target) return
  openedResponseId = response.notification.request.identifier
  navRef.navigate(target.name, target.params)
}

export default function RootNavigator() {
  const user = useAuthStore((s) => s.user)
  const responseListener = useRef<Notifications.Subscription | null>(null)

  // Push: человек мог включить уведомления в настройках телефона, а токен — смениться.
  // Перепроверяем при возврате в приложение и при смене токена устройства.
  useEffect(() => {
    if (!user) return
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') setupPush().catch(() => {})
    })
    const tokenChanged = Notifications.addPushTokenListener(() => {
      setupPush().catch(() => {})
    })
    return () => {
      appState.remove()
      tokenChanged.remove()
    }
  }, [user?.id])

  useEffect(() => {
    // Холодный старт по уведомлению
    Notifications.getLastNotificationResponseAsync()
      .then((resp) => {
        if (resp?.notification.request.content.data && resp.notification.request.identifier !== openedResponseId) {
          // Дать времени NavigationContainer прогрузиться
          setTimeout(() => handleNotificationTap(resp, user?.role), 500)
        }
      })
      .catch(() => {})

    // На лету (тап по баннеру, когда приложение открыто)
    responseListener.current =
      Notifications.addNotificationResponseReceivedListener((resp) => {
        handleNotificationTap(resp, user?.role)
      })
    return () => {
      if (responseListener.current) {
        responseListener.current.remove()
      }
    }
  }, [user?.role])

  return (
    <NavigationContainer
      theme={navTheme()}
      ref={navRef}
      initialState={savedNavUser === user?.id ? savedNavState : undefined}
      onStateChange={(state) => {
        savedNavState = state
        savedNavUser = user?.id
      }}
    >
      {user ? user.mustChangePassword ? <MustChangePasswordScreen /> : <MainNavigator /> : <AuthNavigator />}
    </NavigationContainer>
  )
}
