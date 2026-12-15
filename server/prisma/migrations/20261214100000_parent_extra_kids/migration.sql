-- Один родительский аккаунт на номер телефона: все дети одного номера в одном аккаунте.
-- До этого родитель мог быть привязан только к одному ребёнку (User.childId). Первый ребёнок остаётся в childId,
-- второй, третий… попадают в эту таблицу. Неявная M:N в Prisma → join-таблица _ParentExtraKids (A=Student, B=User).
-- Только добавление: существующие данные и аккаунты не меняются, таблица пуста до первого «Дать доступ» второму ребёнку.

CREATE TABLE "_ParentExtraKids" (
  "A" TEXT NOT NULL,
  "B" TEXT NOT NULL
);

CREATE UNIQUE INDEX "_ParentExtraKids_AB_unique" ON "_ParentExtraKids"("A", "B");
CREATE INDEX "_ParentExtraKids_B_index" ON "_ParentExtraKids"("B");

ALTER TABLE "_ParentExtraKids"
  ADD CONSTRAINT "_ParentExtraKids_A_fkey"
  FOREIGN KEY ("A") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_ParentExtraKids"
  ADD CONSTRAINT "_ParentExtraKids_B_fkey"
  FOREIGN KEY ("B") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
