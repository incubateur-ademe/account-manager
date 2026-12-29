ALTER TYPE "CaseKind" ADD VALUE 'CUSTOM';
ALTER TYPE "PlanKind" ADD VALUE 'CUSTOM' BEFORE 'DRIFT_FIX';
ALTER TYPE "TemplateKind" ADD VALUE 'CUSTOM';

ALTER TABLE "PlanTemplate" ADD COLUMN "label" TEXT, ADD COLUMN "extendsId" TEXT;

CREATE UNIQUE INDEX "PlanTemplate_label_key" ON "PlanTemplate"("label");
CREATE UNIQUE INDEX "PlanTemplate_extendsId_ownerKey_key" ON "PlanTemplate"("extendsId", "ownerKey");

ALTER TABLE "PlanTemplate" ADD CONSTRAINT "PlanTemplate_extendsId_fkey"
  FOREIGN KEY ("extendsId") REFERENCES "PlanTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Les deux modeles systeme restent uniques par proprietaire. Les predicats nomment les
-- valeurs existantes et jamais CUSTOM : une valeur ajoutee par ALTER TYPE ne s'utilise
-- pas dans la transaction qui l'ajoute.
DROP INDEX "PlanTemplate_ownerKey_kind_key";
CREATE UNIQUE INDEX "PlanTemplate_un_seul_modele_systeme"
  ON "PlanTemplate"("ownerKey", "kind")
  WHERE "kind" IN ('ONBOARDING', 'OFFBOARDING');

ALTER TABLE "AccessCase"
  ADD COLUMN "templateId" TEXT,
  ADD COLUMN "templateLabel" TEXT,
  ADD COLUMN "leftStartup" TEXT,
  ADD COLUMN "joinedStartup" TEXT;

ALTER TABLE "AccessCase" ADD CONSTRAINT "AccessCase_templateId_fkey"
  FOREIGN KEY ("templateId") REFERENCES "PlanTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

DROP INDEX "AccessCase_un_seul_vivant_par_sens";
CREATE UNIQUE INDEX "AccessCase_un_seul_vivant_par_sens"
  ON "AccessCase"("personId", "kind")
  WHERE "state" IN ('WATCH', 'CANDIDATE', 'CONFIRMED') AND "kind" IN ('ONBOARDING', 'OFFBOARDING');
CREATE UNIQUE INDEX "AccessCase_un_seul_vivant_par_modele"
  ON "AccessCase"("personId", "templateId")
  WHERE "state" IN ('WATCH', 'CANDIDATE', 'CONFIRMED') AND "templateId" IS NOT NULL;
