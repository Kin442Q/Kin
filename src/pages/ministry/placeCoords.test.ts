import { describe, expect, it } from 'vitest'

import type { SchoolRow } from '../../api/ministryApi'
import { placeSchools } from './placeCoords'

const geo = (id: string) => ({ id, nameRu: id, nameTg: id, nameEn: id })

const school = (id: string, extra: Partial<SchoolRow> = {}): SchoolRow =>
  ({
    id,
    name: id,
    latitude: null,
    longitude: null,
    region: geo('rg_gbao'),
    district: geo('ds_gbao_khorog_city'),
    ...extra,
  }) as SchoolRow

describe('placeSchools: где показать школу на карте', () => {
  it('точные координаты школы не трогаем', () => {
    const [p] = placeSchools([school('a', { latitude: 37.5, longitude: 71.6 })])
    expect(p).toMatchObject({ point: [37.5, 71.6], exact: true })
  })

  it('без координат школа ставится в центр своего города', () => {
    const [p] = placeSchools([school('a')])
    expect(p.exact).toBe(false)
    expect(p.point[0]).toBeCloseTo(37.4897, 4)
    expect(p.point[1]).toBeCloseTo(71.5531, 4)
  })

  it('район без известного центра: центр области', () => {
    const [p] = placeSchools([school('a', { district: geo('ds_gbao_rushon') })])
    expect(p.exact).toBe(false)
    expect(p.point[0]).toBeCloseTo(37.4897, 4)
  })

  it('нет ни координат, ни района, ни области: школы на карте нет', () => {
    expect(placeSchools([school('a', { district: null, region: null })])).toEqual([])
  })

  it('четыре школы одного города раздвигаются и не лежат друг на друге', () => {
    const placed = placeSchools(['d', 'a', 'c', 'b'].map((id) => school(id)))
    const keys = new Set(placed.map((p) => p.point.join(',')))
    expect(keys.size).toBe(4)
    for (const p of placed) {
      expect(Math.abs(p.point[0] - 37.4897)).toBeLessThan(0.03)
      expect(Math.abs(p.point[1] - 71.5531)).toBeLessThan(0.03)
    }
  })

  it('место школы не зависит от порядка списка', () => {
    const forward = placeSchools([school('a'), school('b')])
    const reverse = placeSchools([school('b'), school('a')])
    const at = (list: ReturnType<typeof placeSchools>, id: string) => list.find((p) => p.school.id === id)!.point
    expect(at(forward, 'a')).toEqual(at(reverse, 'a'))
    expect(at(forward, 'b')).toEqual(at(reverse, 'b'))
  })

  it('школа с точным местом рядом с примерными остаётся на месте', () => {
    const placed = placeSchools([school('a', { latitude: 37.45, longitude: 71.5 }), school('b'), school('c')])
    expect(placed.find((p) => p.school.id === 'a')?.point).toEqual([37.45, 71.5])
    expect(placed.filter((p) => !p.exact)).toHaveLength(2)
  })
})
