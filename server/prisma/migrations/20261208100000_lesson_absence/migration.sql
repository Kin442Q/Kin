-- «Не был на уроке»: пропуск одного урока (предмета). Пропуск всего дня остаётся в "Attendance".
CREATE TABLE "LessonAbsence" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "markedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonAbsence_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LessonAbsence_studentId_subjectId_date_key" ON "LessonAbsence"("studentId", "subjectId", "date");

CREATE INDEX "LessonAbsence_groupId_subjectId_date_idx" ON "LessonAbsence"("groupId", "subjectId", "date");

ALTER TABLE "LessonAbsence" ADD CONSTRAINT "LessonAbsence_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "LessonAbsence" ADD CONSTRAINT "LessonAbsence_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "LessonAbsence" ADD CONSTRAINT "LessonAbsence_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;
