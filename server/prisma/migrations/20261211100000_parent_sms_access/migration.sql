-- CreateEnum
CREATE TYPE "ParentRelation" AS ENUM ('MOTHER', 'FATHER');

-- CreateEnum
CREATE TYPE "ParentSmsStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "ParentSmsAccess" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "kindergartenId" TEXT,
    "relation" "ParentRelation" NOT NULL,
    "phone" TEXT NOT NULL,
    "parentUserId" TEXT,
    "actorId" TEXT,
    "status" "ParentSmsStatus" NOT NULL DEFAULT 'PENDING',
    "failReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ParentSmsAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ParentSmsAccess_phone_createdAt_idx" ON "ParentSmsAccess"("phone", "createdAt");

-- CreateIndex
CREATE INDEX "ParentSmsAccess_studentId_relation_createdAt_idx" ON "ParentSmsAccess"("studentId", "relation", "createdAt");

-- CreateIndex
CREATE INDEX "ParentSmsAccess_kindergartenId_createdAt_idx" ON "ParentSmsAccess"("kindergartenId", "createdAt");

-- AddForeignKey
ALTER TABLE "ParentSmsAccess" ADD CONSTRAINT "ParentSmsAccess_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ParentSmsAccess" ADD CONSTRAINT "ParentSmsAccess_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
