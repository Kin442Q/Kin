import type { SchoolRow } from '../../api/ministryApi'

/* ============================================================
   Где показать школу на карте. Если координаты школа не задала, ставим её
   в центр своего города или района, а если и его нет — в центр области.
   Такое место примерное, и карта рисует его по-другому, чем точное.
   Точки городов и областей приблизительные (по центру города), для карты
   всей страны этого достаточно.
   ============================================================ */

type Point = [number, number]

/** Центры областей: если неизвестен район, школа попадает сюда. */
const REGION_CENTER: Record<string, Point> = {
  rg_dushanbe: [38.5598, 68.787],
  rg_gbao: [37.4897, 71.5531],
  rg_sughd: [40.2826, 69.6222],
  rg_khatlon: [37.8363, 68.7807],
  rg_drs: [38.55, 68.8],
}

/** Центры городов и районов, где центр известен (id — из справочника районов). */
const PLACE_CENTER: Record<string, Point> = {
  ds_dushanbe_ismoili_somoni: [38.5598, 68.787],
  ds_dushanbe_sino: [38.5598, 68.787],
  ds_dushanbe_firdavsi: [38.5598, 68.787],
  ds_dushanbe_shohmansur: [38.5598, 68.787],
  ds_gbao_khorog_city: [37.4897, 71.5531],
  ds_gbao_shughnon: [37.4897, 71.5531],
  ds_gbao_murghob: [38.1706, 73.9564],
  ds_gbao_ishkoshim: [36.7283, 71.61],
  ds_gbao_vanj: [38.368, 71.454],
  ds_gbao_darvoz: [38.459, 70.788],
  ds_sughd_khujand_city: [40.2826, 69.6222],
  ds_sughd_panjakent_city: [39.4953, 67.6092],
  ds_sughd_istaravshan_city: [39.9142, 69.0036],
  ds_sughd_isfara_city: [40.1228, 70.6247],
  ds_sughd_konibodom_city: [40.2886, 70.4306],
  ds_sughd_ayni: [39.3817, 68.5497],
  ds_khatlon_bokhtar_city: [37.8363, 68.7807],
  ds_khatlon_kulob_city: [37.9148, 69.7846],
  ds_khatlon_norek_city: [38.3933, 69.3175],
  ds_drs_vahdat_city: [38.5568, 68.8731],
  ds_drs_hisor_city: [38.5253, 68.5547],
  ds_drs_roghun_city: [38.6978, 69.7667],
  ds_drs_tursunzoda_city: [38.5083, 68.2292],
}

export type MapSchool = {
  school: SchoolRow
  point: Point
  /** true — координаты задала сама школа; false — место примерное (по району или области). */
  exact: boolean
}

/** Радиус кольца, по которому раздвигаются школы одного примерного места, в градусах (около 2 км). */
const SPREAD = 0.018

/**
 * Места школ для карты. Школы без места вовсе (нет ни координат, ни известного района или
 * области) в список не попадают. Примерные школы одного места раздвигаем по кольцу,
 * чтобы метки не лежали друг на друге; порядок кольца не зависит от порядка списка.
 */
export function placeSchools(schools: SchoolRow[]): MapSchool[] {
  const placed: MapSchool[] = []
  for (const school of schools) {
    if (school.latitude != null && school.longitude != null) {
      placed.push({ school, point: [school.latitude, school.longitude], exact: true })
      continue
    }
    const centre = (school.district?.id && PLACE_CENTER[school.district.id]) || (school.region?.id && REGION_CENTER[school.region.id])
    if (centre) placed.push({ school, point: [centre[0], centre[1]], exact: false })
  }

  const groups = new Map<string, MapSchool[]>()
  for (const p of placed) {
    if (p.exact) continue
    const key = p.point.join(',')
    groups.set(key, [...(groups.get(key) ?? []), p])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    group.sort((a, b) => a.school.id.localeCompare(b.school.id))
    group.forEach((p, i) => {
      const angle = (2 * Math.PI * i) / group.length
      const [lat, lng] = p.point
      p.point = [lat + SPREAD * Math.cos(angle), lng + (SPREAD * Math.sin(angle)) / Math.cos((lat * Math.PI) / 180)]
    })
  }
  return placed
}
