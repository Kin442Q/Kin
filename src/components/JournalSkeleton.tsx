import { uiText } from '../i18n/uiText'

// Сколько колонок-уроков рисуем в заглушке: реальных дат до загрузки ещё не знаем.
const DATE_CELLS = 12
// Больше строк не рисуем: заглушка должна быть лёгкой, а журнал всё равно прокручивается.
const MAX_ROWS = 30

/**
 * Скелетон журнала оценок: пока грузятся оценки нового предмета (или четверти),
 * показываем таблицу-заглушку, а не оценки прежнего предмета. Имена учеников уже
 * известны, поэтому они настоящие, а баллы и клетки — мерцающие полоски.
 */
export default function JournalSkeleton({ names }: { names: string[] }) {
  const rows = names.slice(0, MAX_ROWS)
  const cells = Array.from({ length: DATE_CELLS }, (_, i) => i)
  return (
    <div className="gj-wrap" role="status" aria-busy="true" aria-label={uiText('Загружаю...')}>
      <table className="gj">
        <thead>
          <tr>
            <th className="gj-th gj-sticky gj-col-idx">№</th>
            <th className="gj-th gj-sticky gj-col-name">{uiText('Ученик')}</th>
            <th className="gj-th gj-sticky gj-col-avg">{uiText('Сред.')}</th>
            <th className="gj-th gj-sticky gj-col-term">{uiText('Чет.')}</th>
            {cells.map((i) => (
              <th key={i} className="gj-th gj-date">
                <span className="gj-sk gj-sk--date" />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((name, i) => (
            <tr key={i}>
              <td className="gj-sticky gj-col-idx">{i + 1}</td>
              <td className="gj-sticky gj-col-name">
                <div className="gj-sk-name">{name}</div>
              </td>
              <td className="gj-sticky gj-col-avg">
                <span className="gj-sk gj-sk--avg" />
              </td>
              <td className="gj-sticky gj-col-term">
                <span className="gj-sk gj-sk--avg" />
              </td>
              {cells.map((j) => (
                <td key={j} className="gj-cell gj-cell--sk">
                  <span className="gj-sk gj-sk--grade" />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
