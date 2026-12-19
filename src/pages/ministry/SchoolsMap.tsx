import { useEffect, useMemo } from 'react'
import { CircleMarker, MapContainer, Popup, TileLayer, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

import { uiText } from '../../i18n/uiText'
import { SP } from '../../components/sprout'
import type { SchoolRow } from '../../api/ministryApi'
import { num, pct, placeName } from './shared'
import { placeSchools } from './placeCoords'

/** Центр Таджикистана: карта открывается на всю страну, пока нет ни одной школы с местом. */
const TAJIKISTAN: [number, number] = [38.9, 71.0]

/** Цвет метки школы, у которой оценки выше шкалы: её средний балл недостоверен, поэтому не зелёный и не красный. */
export const SCALE_MISMATCH_COLOR = '#8B7BD4'
const NO_GRADES_COLOR = '#94a3b8'

/**
 * Цвет метки по среднему баллу: красный — низкий, зелёный — высокий, серый — оценок нет,
 * фиолетовый — оценки выше шкалы школы (шкалу надо проверить).
 */
export function markerColor(avgPercent: number | null, scaleMismatch = false): string {
  if (scaleMismatch) return SCALE_MISMATCH_COLOR
  if (avgPercent == null) return NO_GRADES_COLOR
  const t = Math.min(1, Math.max(0, (avgPercent - 50) / 50))
  return `hsl(${Math.round(t * 130)}, 70%, 42%)`
}

/** Размер метки: чем больше учеников, тем крупнее, но в разумных пределах. */
export function markerRadius(students: number): number {
  return 11 + Math.min(9, Math.sqrt(Math.max(0, students)) / 2.5)
}

function FitToSchools({ points }: { points: Array<[number, number]> }) {
  const map = useMap()
  useEffect(() => {
    if (!points.length) return
    // Одна точка: показываем её и окрестности, а не приближаем до крыш.
    if (points.length === 1) map.setView(points[0], 11)
    else map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 12 })
  }, [points, map])
  return null
}

const MAP_STYLE = `
.ministry-map .leaflet-tile-pane { filter: saturate(0.7) contrast(0.96); }
.ministry-map .leaflet-popup-content-wrapper { border-radius: 14px; box-shadow: 0 10px 30px -10px rgba(16,40,42,0.35); }
.ministry-map .leaflet-popup-content { margin: 14px 16px; }
.ministry-map-legend { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: center; padding: 12px 4px 0; font-size: 12.5px; }
.ministry-map-legend span { display: inline-flex; align-items: center; gap: 6px; }
`

function Dot({ color, dashed }: { color: string; dashed?: boolean }) {
  return (
    <i
      style={{
        width: 12,
        height: 12,
        borderRadius: '50%',
        background: dashed ? 'transparent' : color,
        border: dashed ? `2px dashed ${color}` : '2px solid #fff',
        boxShadow: dashed ? 'none' : '0 0 0 1px rgba(16,40,42,0.18)',
        display: 'inline-block',
      }}
    />
  )
}

function Legend() {
  return (
    <div className="ministry-map-legend" style={{ color: SP.textMid }}>
      <span>
        {uiText('Средний балл')}:
        <i
          style={{
            width: 74,
            height: 10,
            borderRadius: 6,
            background: `linear-gradient(90deg, ${markerColor(50)}, ${markerColor(75)}, ${markerColor(100)})`,
            display: 'inline-block',
          }}
        />
        {uiText('низкий')} → {uiText('высокий')}
      </span>
      <span>
        <Dot color={NO_GRADES_COLOR} />
        {uiText('Нет оценок')}
      </span>
      <span>
        <Dot color={SCALE_MISMATCH_COLOR} />
        {uiText('Проверить шкалу')}
      </span>
      <span>
        <Dot color="#0D7A7C" dashed />
        {uiText('примерное место (по району)')}
      </span>
    </div>
  )
}

/**
 * Карта школ: метка на каждую школу, цвет — средний балл, размер — число учеников. Школа без
 * координат показана пунктирным кольцом в центре своего города или района: точное место
 * школа задаёт в настройках.
 */
export default function SchoolsMap({ schools, height = 520 }: { schools: SchoolRow[]; height?: number }) {
  const placed = useMemo(() => placeSchools(schools), [schools])
  const points = useMemo(() => placed.map((p) => p.point), [placed])

  return (
    <div>
      <style>{MAP_STYLE}</style>
      <div
        className="ministry-map"
        style={{ height, borderRadius: 18, overflow: 'hidden', border: '1px solid var(--sp-border)', boxShadow: '0 10px 30px -18px rgba(16,40,42,0.35)' }}
      >
        <MapContainer center={TAJIKISTAN} zoom={7} style={{ width: '100%', height: '100%' }} scrollWheelZoom>
          <TileLayer
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          />
          <FitToSchools points={points} />
          {placed.map(({ school: s, point, exact }) => {
            const color = markerColor(s.avgPercent, s.flags.scaleMismatch)
            return (
              <CircleMarker
                key={s.id}
                center={point}
                radius={markerRadius(s.students)}
                pathOptions={
                  exact
                    ? { color: '#fff', weight: 2.5, fillColor: color, fillOpacity: 0.95 }
                    : { color, weight: 2.5, dashArray: '5 5', fillColor: color, fillOpacity: 0.32 }
                }
              >
                <Popup>
                  <div style={{ fontSize: 13, lineHeight: 1.5, color: SP.text, minWidth: 190 }}>
                    <div style={{ fontWeight: 700, fontSize: 14.5 }}>{s.name}</div>
                    <div style={{ color: SP.muted, marginBottom: 8 }}>{[placeName(s.region), placeName(s.district)].filter(Boolean).join(' · ')}</div>
                    <div>
                      {uiText('Средний балл')}: <b>{pct(s.avgPercent)}</b>
                    </div>
                    {s.flags.scaleMismatch && (
                      <div style={{ color: SCALE_MISMATCH_COLOR, fontStyle: 'italic' }}>{uiText('Оценки выше шкалы школы: проверьте шкалу')}</div>
                    )}
                    <div>
                      {uiText('Качество знаний')}: <b>{pct(s.quality)}</b>
                    </div>
                    <div>
                      {uiText('Посещаемость')}: <b>{pct(s.attendanceRate)}</b>
                    </div>
                    <div>
                      {uiText('Учеников')}: <b>{s.students.toLocaleString('ru-RU')}</b> · {uiText('Учеников на учителя')}: <b>{num(s.studentsPerTeacher)}</b>
                    </div>
                    {!exact && <div style={{ marginTop: 8, color: SP.muted, fontSize: 12 }}>{uiText('Положение примерное: по району')}</div>}
                  </div>
                </Popup>
              </CircleMarker>
            )
          })}
        </MapContainer>
      </div>
      <Legend />
    </div>
  )
}
