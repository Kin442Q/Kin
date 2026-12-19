import { kidsOfParent } from './parent-kids'

describe('kidsOfParent — дети родительского аккаунта', () => {
  it('три пути: основной ребёнок (childId), обратная связь по childId и дополнительные дети (extraKids)', () => {
    expect(kidsOfParent({ sub: 'p1', childId: 'c1' })).toEqual([
      { id: 'c1' },
      { parents: { some: { id: 'p1' } } },
      { extraParents: { some: { id: 'p1' } } },
    ])
  })

  it('childId пуст (все дети через extraKids): первое условие не совпадёт ни с одним учеником', () => {
    expect(kidsOfParent({ sub: 'p1', childId: null })[0]).toEqual({ id: '__none__' })
    expect(kidsOfParent({ sub: 'p1' })[0]).toEqual({ id: '__none__' })
    // а дополнительные дети остаются доступны
    expect(kidsOfParent({ sub: 'p1', childId: null })[2]).toEqual({ extraParents: { some: { id: 'p1' } } })
  })
})
