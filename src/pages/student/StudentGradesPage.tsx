import { uiText } from '../../i18n/uiText'
import { useEffect, useState } from 'react'
import { App as AntdApp, Spin, Table, Tag } from 'antd'
import { GraduationCap } from 'lucide-react'
import dayjs from 'dayjs'

import { SP, SproutCard, SproutEmpty, SproutPageHeader } from '../../components/sprout'
import { studentApi, type StudentGrade, type StudentGrades } from '../../api/schoolApi'
import TermGradesCard from '../../components/TermGradesCard'
import AbsencesCard from '../../components/AbsencesCard'
import { schoolYearStart } from '../../lib/schoolYear'
import { essayCaption, formatGrade, isEssay } from '../../lib/essayGrade'
import type { AttendanceDay } from '../../api/parentApi'
import type { StudentTermReport } from '../../api/termGradesApi'

const gradeColor = (v: number) => (v >= 9 ? 'green' : v >= 7 ? 'cyan' : v >= 5 ? 'orange' : 'red')

/** Мои оценки и средний балл по предметам. */
export default function StudentGradesPage() {
  const { message } = AntdApp.useApp()
  const [data, setData] = useState<StudentGrades | null>(null)
  const [termReport, setTermReport] = useState<StudentTermReport | null>(null)
  const [absences, setAbsences] = useState<AttendanceDay[] | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    studentApi
      .grades()
      .then(setData)
      .catch((e) => message.error(e?.response?.data?.message || uiText("Не удалось загрузить оценки")))
      .finally(() => setLoading(false))
    // Раздел периодов у школы может быть выключен — тогда просто без итогов.
    studentApi
      .termGrades()
      .then(setTermReport)
      .catch(() => setTermReport(null))
    // Без раздела посещаемости — без пропусков.
    Promise.all([
      studentApi.absences(schoolYearStart()),
      studentApi.lessonAbsences(schoolYearStart()).catch(() => []),
    ])
      .then(([days, lessons]) => setAbsences([...days, ...lessons]))
      .catch(() => setAbsences(null))
  }, [message])

  const hasTerms = !!termReport?.terms.length

  return (
    <div>
      <SproutPageHeader
        title={uiText("Мои оценки")}
        icon={<GraduationCap size={22} strokeWidth={2} />}
        iconAccent="mint"
        description={uiText("Оценки по предметам и средний балл")}
      />

      <Spin spinning={loading}>
        <TermGradesCard report={termReport} />
        <AbsencesCard items={absences} />
        {!data || data.items.length === 0 ? (
          // Итоги четвертей уже есть (учитель поставил без текущих оценок) — «оценок нет» не пишем.
          !hasTerms && (
            <SproutCard>
              <SproutEmpty
                icon={<GraduationCap size={32} strokeWidth={1.8} />}
                title={uiText("Оценок пока нет")}
                description={uiText("Они появятся, как только учителя начнут их выставлять")}
                minHeight={200}
              />
            </SproutCard>
          )
        ) : (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 12 }}>
              {data.averages.map((a) => (
                <SproutCard key={a.subject.id} padding={14}>
                  <div style={{ fontSize: 12, color: SP.muted, fontWeight: 600 }}>{a.subject.name}</div>
                  <div style={{ fontSize: 28, fontWeight: 800, color: a.subject.color }}>{a.average}</div>
                  <div style={{ fontSize: 11, color: SP.muted }}>{uiText("оценок:") + " "}{a.count}</div>
                </SproutCard>
              ))}
            </div>

            <SproutCard style={{ marginTop: 16 }}>
              <Table<StudentGrade>
                rowKey="id"
                size="small"
                pagination={{ pageSize: 15, hideOnSinglePage: true }}
                dataSource={data.items}
                columns={[
                  { title: uiText("Дата"), dataIndex: 'date', width: 110, render: (d: string) => dayjs(d).format('DD.MM.YYYY') },
                  {
                    title: uiText("Предмет"),
                    key: 'subject',
                    render: (_, g) => (
                      <>
                        <Tag style={{ background: g.subject.color, color: '#fff', border: 'none' }}>{g.subject.name}</Tag>
                        {isEssay(g) && <div style={{ fontSize: 12, color: SP.muted, marginTop: 4 }}>{essayCaption(g)}</div>}
                      </>
                    ),
                  },
                  {
                    title: uiText("Оценка"),
                    dataIndex: 'value',
                    width: 90,
                    render: (v: number) => <Tag color={gradeColor(v)}>{formatGrade(v)}</Tag>,
                  },
                  { title: uiText("Комментарий"), dataIndex: 'comment', render: (c: string | null) => c || '—' },
                ]}
              />
            </SproutCard>
          </>
        )}
      </Spin>
    </div>
  )
}
