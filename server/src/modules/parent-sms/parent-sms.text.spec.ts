import {
  SMS_MAX_PARTS,
  parentAccessSms,
  parentChildAddedWithPasswordSms,
  shortName,
  smsParts,
} from './parent-sms.text'

describe('parentAccessSms', () => {
  const base = { phone: '+992921234567', password: 'k7m2p9qx' }

  it('логин, пароль и просьба сменить пароль, по-русски', () => {
    expect(parentAccessSms(base)).toBe('Мактаби ман. Логин: +992921234567, пароль: k7m2p9qx. После входа смените пароль.')
  })

  it('укладывается в две части SMS', () => {
    expect(smsParts(parentAccessSms(base))).toBeLessThanOrEqual(SMS_MAX_PARTS)
  })
})

describe('parentChildAddedWithPasswordSms', () => {
  const p = { phone: '+992921234567', password: 'k7m2p9qx' }

  it('ребёнок добавлен и сразу логин с новым паролем', () => {
    expect(parentChildAddedWithPasswordSms({ ...p, childName: 'Али' })).toBe(
      'Мактаби ман. Ребёнок Али добавлен в ваш аккаунт. Логин: +992921234567, пароль: k7m2p9qx. После входа смените пароль.',
    )
  })

  it('даже с очень длинным именем и именем с переводом строки остаётся в двух частях SMS', () => {
    for (const childName of [undefined, 'Али', 'Абдурахмонзода-Шарифуддинов Мухаммадсодиқ', 'Қурбон\nАли']) {
      expect(smsParts(parentChildAddedWithPasswordSms({ ...p, childName }))).toBeLessThanOrEqual(SMS_MAX_PARTS)
    }
  })
})

describe('shortName', () => {
  it('режет длинное, убирает переводы строк и лишние пробелы', () => {
    expect(shortName('  Али   Рахимов ')).toBe('Али Рахимов')
    expect(shortName('Мухаммадсодиқзода Абдуллоҳ', 10).length).toBeLessThanOrEqual(10)
    expect(shortName('Али\nРахимов')).toBe('Али Рахимов')
    expect(shortName('   ')).toBe('')
  })
})

describe('smsParts', () => {
  it('70 знаков — одна часть, дальше по 67', () => {
    expect(smsParts('а'.repeat(70))).toBe(1)
    expect(smsParts('а'.repeat(71))).toBe(2)
    expect(smsParts('а'.repeat(134))).toBe(2)
    expect(smsParts('а'.repeat(135))).toBe(3)
  })
})
