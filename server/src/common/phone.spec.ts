import { maskPhone, normalizeTjPhone, phoneLoginVariants } from './phone'

describe('normalizeTjPhone', () => {
  it.each([
    ['+992921234567', '+992921234567'],
    ['+992 92 123 45 67', '+992921234567'],
    ['992921234567', '+992921234567'],
    ['00992921234567', '+992921234567'],
    ['92 123 45 67', '+992921234567'],
    ['921234567', '+992921234567'],
    ['(92) 123-45-67', '+992921234567'],
    ['0921234567', '+992921234567'],
  ])('%s → %s', (raw, want) => {
    expect(normalizeTjPhone(raw)).toBe(want)
  })

  it.each([
    [''],
    [null],
    [undefined],
    ['+992 '], // заготовка поля в форме: пустой номер
    ['12345'],
    ['+7 912 345 67 89'], // чужая страна
    ['+992 02 123 45 67'], // после кода страны не бывает нуля
    ['abc'],
  ])('%p — не номер', (raw) => {
    expect(normalizeTjPhone(raw as string)).toBeNull()
  })
})

describe('phoneLoginVariants', () => {
  it('даёт как набрано и нормальный вид', () => {
    const v = phoneLoginVariants(' 92 123 45 67 ')
    expect(v).toEqual(expect.arrayContaining(['92 123 45 67', '+992921234567', '992921234567', '921234567']))
  })
  it('не номер — только как набрано', () => {
    expect(phoneLoginVariants('12345')).toEqual(['12345'])
    expect(phoneLoginVariants('   ')).toEqual([])
  })
})

describe('maskPhone', () => {
  it('прячет середину', () => {
    expect(maskPhone('+992921234567')).toBe('+992•••••4567')
  })
})
