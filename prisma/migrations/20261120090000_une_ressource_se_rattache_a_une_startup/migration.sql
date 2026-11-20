-- CreateTable
CREATE TABLE "ResourceAssignment" (
    "id" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "startupGhid" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endedBy" TEXT,

    CONSTRAINT "ResourceAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ResourceAssignment_startupGhid_endedAt_idx" ON "ResourceAssignment"("startupGhid", "endedAt");

-- CreateIndex
CREATE INDEX "ResourceAssignment_resourceId_endedAt_idx" ON "ResourceAssignment"("resourceId", "endedAt");

-- AddForeignKey
ALTER TABLE "ResourceAssignment" ADD CONSTRAINT "ResourceAssignment_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "Resource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Un seul rattachement vivant par couple : deux clics sur le meme bouton ne doivent pas
-- compter deux fois la meme ressource. Prisma ne declare pas un index partiel et le laisse
-- en place, comme AccessCase_un_seul_vivant_par_sens.
CREATE UNIQUE INDEX "ResourceAssignment_un_seul_vivant" ON "ResourceAssignment"("resourceId", "startupGhid") WHERE "endedAt" IS NULL;
