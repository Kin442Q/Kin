/**
 * Seed для NestJS-стека. Создаёт SUPER_ADMIN, ADMIN, 4 группы, 4 учителя,
 * учеников, платежи текущего месяца, базовые расходы.
 *
 *   npm run seed
 */
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { randomBytes } from 'node:crypto'

/**
 * Пароли не хранятся в репозитории (он публичный): берём SEED_PASSWORD или создаём случайный.
 * Скрипт заполняет базу тестовыми данными и не должен запускаться на боевой базе.
 */
if (process.env.NODE_ENV === 'production') {
  console.error('seed: NODE_ENV=production — тестовые данные на боевую базу не заливаем')
  process.exit(1)
}
const SEED_PASSWORD = process.env.SEED_PASSWORD || randomBytes(9).toString('base64url') + '!1'

const prisma = new PrismaClient()

async function main() {
  const month = new Date().toISOString().slice(0, 7)
  const pwAdmin = await bcrypt.hash(SEED_PASSWORD, 10)
  const pwTeacher = await bcrypt.hash(SEED_PASSWORD, 10)

  // ---------- Глобальный супер-админ (владелец платформы) --------
  // У этого пользователя НЕТ kindergartenId — он управляет всеми школами.
  const pwOwner = await bcrypt.hash(SEED_PASSWORD, 10)
  await prisma.user.upsert({
    where: { email: 'owner@kindergarten.tj' },
    update: { kindergartenId: null, role: 'SUPER_ADMIN' },
    create: {
      email: 'owner@kindergarten.tj',
      passwordHash: pwOwner,
      fullName: 'Владелец платформы',
      role: 'SUPER_ADMIN',
      kindergartenId: null,
      isActive: true,
    },
  })

  // ---------- Садик (multi-tenant) ------------------------------
  const kindergarten = await prisma.kindergarten.upsert({
    where: { slug: 'default' },
    update: {},
    create: {
      slug: 'default',
      name: 'Моя школа',
      address: 'Душанбе',
      isActive: true,
      type: 'SCHOOL',
    },
  })

  // ---------- Группы --------------------------------------------
  const groups = [
    { id: 'g-sun',    name: '1А',        ageRange: '7–8 лет',  capacity: 20, monthlyFee: 1200, fixedMonthlyExpense: 6000, color: '#f59e0b' },
    { id: 'g-star',   name: '2А',        ageRange: '8–9 лет',  capacity: 20, monthlyFee: 1300, fixedMonthlyExpense: 6500, color: '#6366f1' },
    { id: 'g-rain',   name: '3А',        ageRange: '9–10 лет', capacity: 20, monthlyFee: 1400, fixedMonthlyExpense: 7000, color: '#10b981' },
    { id: 'g-flower', name: '4А',        ageRange: '10–11 лет', capacity: 20, monthlyFee: 1100, fixedMonthlyExpense: 7500, color: '#ec4899' },
  ]
  for (const g of groups) {
    await prisma.group.upsert({
      where: { id: g.id },
      update: { ...g, kindergartenId: kindergarten.id },
      create: { ...g, kindergartenId: kindergarten.id },
    })
  }

  // ---------- Пользователи: 2 админа и 4 учителя ----------------
  await prisma.user.upsert({
    where: { email: 'admin@kindergarten.tj' },
    update: { kindergartenId: kindergarten.id },
    create: {
      email: 'admin@kindergarten.tj',
      passwordHash: pwAdmin,
      fullName: 'Администратор',
      role: 'ADMIN',
      isActive: true,
      kindergartenId: kindergarten.id,
    },
  })
  await prisma.user.upsert({
    where: { email: 'superadmin@kindergarten.tj' },
    update: { kindergartenId: kindergarten.id },
    create: {
      email: 'superadmin@kindergarten.tj',
      passwordHash: pwAdmin,
      fullName: 'Super Admin',
      role: 'SUPER_ADMIN',
      isActive: true,
      kindergartenId: kindergarten.id,
    },
  })

  /** [email, телефон, ФИО, groupId, terminalCode, hourlyRate] */
  const teachers: Array<[string, string, string, string, string, number]> = [
    ['teacher1@kindergarten.tj', '+992901111111', 'Зарина Аминова',   'g-sun',    'T001', 45],
    ['teacher2@kindergarten.tj', '+992902222222', 'Мадина Каримова',  'g-star',   'T002', 50],
    ['teacher3@kindergarten.tj', '+992903333333', 'Шахноза Турсунова','g-rain',   'T003', 55],
    ['teacher4@kindergarten.tj', '+992904444444', 'Гулнора Назарова', 'g-flower', 'T004', 50],
  ]
  for (const [email, phone, fullName, groupId, terminalCode, hourlyRate] of teachers) {
    await prisma.user.upsert({
      where: { email },
      update: {
        phone,
        groupId,
        role: 'TEACHER',
        isActive: true,
        kindergartenId: kindergarten.id,
        terminalCode,
        salaryMode: 'HOURLY',
        hourlyRate: hourlyRate as any,
        workNorm: 176,
      },
      create: {
        email,
        phone,
        passwordHash: pwTeacher,
        fullName,
        role: 'TEACHER',
        groupId,
        isActive: true,
        kindergartenId: kindergarten.id,
        terminalCode,
        salaryMode: 'HOURLY',
        hourlyRate: hourlyRate as any,
        workNorm: 176,
      },
    })
  }

  // ---------- Ученики и платежи ---------------------------------
  const namesM = ['Аброр', 'Бахтиёр', 'Икром', 'Темур', 'Шохрух']
  const namesF = ['Амина', 'Дилноза', 'Малика', 'Севара', 'Шахзода']
  const lastNames = ['Алиев', 'Каримов', 'Махмадов', 'Бобоев', 'Юсупов']

  const perGroup = { 'g-sun': 15, 'g-star': 18, 'g-rain': 12, 'g-flower': 10 } as const
  let ix = 0
  for (const g of groups) {
    const n = (perGroup as Record<string, number>)[g.id] ?? 12
    for (let i = 0; i < n; i++) {
      const isF = (ix + i) % 2 === 0
      const id = `s-${g.id}-${i + 1}`
      const student = await prisma.student.upsert({
        where: { id },
        update: { kindergartenId: kindergarten.id },
        create: {
          id,
          firstName: (isF ? namesF : namesM)[(ix + i) % 5],
          lastName: lastNames[(ix + i) % 5] + (isF ? 'а' : ''),
          gender: isF ? 'FEMALE' : 'MALE',
          birthDate: new Date(2022, i % 12, 15),
          groupId: g.id,
          kindergartenId: kindergarten.id,
          motherName: 'Мама',
          motherPhone: '+992 90 100 0' + (100 + i),
          monthlyFee: g.monthlyFee,
        },
      })
      const paid = i % 5 !== 0
      await prisma.payment.upsert({
        where: { studentId_month: { studentId: student.id, month } },
        update: { amount: g.monthlyFee, paid, paidAt: paid ? new Date() : null },
        create: {
          studentId: student.id,
          month,
          amount: g.monthlyFee,
          paid,
          paidAt: paid ? new Date() : null,
          method: paid ? 'CASH' : null,
        },
      })
    }
    ix += n
  }

  // ---------- Расходы текущего месяца ---------------------------
  const expenses = [
    { category: 'SALARIES',  description: 'З/п административного штата', amount: 11300 },
    { category: 'RENT',      description: 'Аренда здания',                amount: 9000 },
    { category: 'UTILITIES', description: 'Электричество, вода, газ',    amount: 2200 },
    { category: 'FOOD',      description: 'Питание',                      amount: 6800 },
    { category: 'TAXES',     description: 'Налоги',                       amount: 4200 },
    { category: 'TOYS',      description: 'Игрушки',                      amount: 1500 },
  ] as const
  for (const e of expenses) {
    await prisma.expense.create({
      data: {
        category: e.category,
        description: e.description,
        amount: e.amount,
        month,
        kindergartenId: kindergarten.id,
      },
    })
  }

  console.log('✓ Seed выполнен. Учетные данные:')
  console.log('')
  console.log('🌐 ВЛАДЕЛЕЦ ПЛАТФОРМЫ (управляет всеми школами):')
  console.log('   Email: owner@kindergarten.tj')
  console.log(`   Пароль: ${SEED_PASSWORD}`)
  console.log('')
  console.log('👑 SUPER ADMIN школы "Моя школа":')
  console.log('   Email: superadmin@kindergarten.tj')
  console.log(`   Пароль: ${SEED_PASSWORD}`)
  console.log('')
  console.log('👤 АДМИНИСТРАТОР школы:')
  console.log('   Email: admin@kindergarten.tj')
  console.log(`   Пароль: ${SEED_PASSWORD}`)
  console.log('')
  console.log(`👨‍🏫 УЧИТЕЛЯ (одинаковый пароль: ${SEED_PASSWORD}):`)
  console.log('   +992901111111 → Зарина (1А)          · T001 · 45 сом/ч')
  console.log('   +992902222222 → Мадина (2А)          · T002 · 50 сом/ч')
  console.log('   +992903333333 → Шахноза (3А)         · T003 · 55 сом/ч')
  console.log('   +992904444444 → Гулнора (4А)         · T004 · 50 сом/ч')
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
