-- Изложение: две исходные оценки рядом с итогом, а сам итог хранится без округления (6,5).
-- Целые оценки при смене типа не меняются. Откат до первой дробной оценки:
-- DROP COLUMN "essayParts" и "value" обратно в INTEGER; позже откат округлит 6,5.

-- AlterTable
ALTER TABLE "Grade" ADD COLUMN     "essayParts" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
ALTER COLUMN "value" SET DATA TYPE DOUBLE PRECISION;
