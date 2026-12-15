import { SMS_ONE_PART_LIMIT, latinName, parentAccessSms, parentChildAddedSms } from './parent-sms.text'

describe('parentAccessSms', () => {
  const base = { phone: '+992921234567', password: 'k7m2p9qx' }

  it('логин, пароль и просьба сменить пароль', () => {
    const t = parentAccessSms(base)
    expect(t).toBe('Maktabi man. Login: +992921234567 Parol: k7m2p9qx. Posle vhoda smenite parol.')
  })

  it('влезает в одно SMS и состоит только из латиницы и знаков (без кириллицы и юникода)', () => {
    const t = parentAccessSms(base)
    expect(t.length).toBeLessThanOrEqual(SMS_ONE_PART_LIMIT)
    expect(t).toMatch(/^[\x20-\x7e]+$/)
  })
})

describe('parentChildAddedSms', () => {
  const phone = '+992921234567'

  it('ребёнок добавлен, логин — номер, пароль не изменился; самого пароля в тексте нет', () => {
    expect(parentChildAddedSms({ phone, childName: 'Али' })).toBe(
      'Maktabi man. Dobavlen rebenok: Ali. Login: +992921234567. Parol ne izmenilsya.',
    )
    expect(parentChildAddedSms({ phone })).toBe('Maktabi man. Dobavlen rebenok. Login: +992921234567. Parol ne izmenilsya.')
    expect(parentChildAddedSms({ phone, childName: 'Али' })).not.toMatch(/Parol: /)
  })

  it('влезает в одно SMS и состоит только из латиницы и знаков, даже с очень длинным именем', () => {
    const longName = 'Абдурахмонзода-Шарифуддинов Мухаммадсодиқ'
    for (const childName of [undefined, 'Али', longName, '123 !!!']) {
      const t = parentChildAddedSms({ phone, childName })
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
