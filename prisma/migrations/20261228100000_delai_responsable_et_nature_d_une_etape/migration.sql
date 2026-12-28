-- CreateEnum
CREATE TYPE "StepNature" AS ENUM ('ACTION', 'NOTIFICATION', 'VERIFICATION');

-- AlterTable
ALTER TABLE "PlanTemplateStep" ADD COLUMN     "delayDays" INTEGER,
ADD COLUMN     "nature" "StepNature" NOT NULL DEFAULT 'ACTION',
ADD COLUMN     "replacedBy" TEXT,
ADD COLUMN     "responsible" TEXT;
