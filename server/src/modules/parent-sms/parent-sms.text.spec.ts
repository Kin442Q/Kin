import { SMS_ONE_PART_LIMIT, latinName, parentAccessSms } from './parent-sms.text'

describe('parentAccessSms', () => {
  const base = { phone: '+992921234567', password: 'k7m2p9qx' }

  it('логин, пароль и просьба сменить пароль', () => {
    const t = parentAccessSms(base)
    expect(t).toBe('Maktabi man. Login: +992921234567 Parol: k7m2p9qx. Posle vhoda smenite parol.')
  })

  it('имя ребёнка латиницей, когда на номер несколько детей', () => {
    expect(parentAccessSms({ ...base, childName: 'Али' })).toBe(
      'Maktabi man, Ali. Login: +992921234567 Parol: k7m2p9qx. Posle vhoda smenite parol.',
    )
  })

  it('влезает в одно SMS и состоит только из латиницы и знаков (без кириллицы и юникода)', () => {
    const longName = 'Абдурахмонзода-Шарифуддинов Мухаммадсодиқ'
    for (const childName of [undefined, 'Али', longName]) {
      const t = parentAccessSms({ ...base, childName })
      expect(t.length).toBeLessThanOrEqual(SMS_ONE_PART_LIMIT)
      expect(t).toMatch(/^[\x20-\x7e]+$/)
    }
  })
})

describe('latinName', () => {
  it('русские и таджикские буквы', () => {
    expect(latinName('Қурбон')).toBe('Qurbon')
    expect(latinName('Ҷамшед')).toBe('Jamshed')
    expect(latinName('Юлия')).toBe('Yuliya')
    expect(latinName('Ғуломӣ')).toBe('Ghulomi')
  })
  it('обрезает длинное и выбрасывает лишнее', () => {
    expect(latinName('Мухаммадсодиқзода Абдуллоҳ', 10).length).toBeLessThanOrEqual(10)
    expect(latinName('123 !!!')).toBe('')
  })
})
