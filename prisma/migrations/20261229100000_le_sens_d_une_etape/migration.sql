-- Le sens d'une etape declaree quitte le modele pour l'etape. Les etapes deja ecrites
-- recoivent celui de leur modele, si bien que leurs plans gardent la meme empreinte.
CREATE TYPE "StepDirection" AS ENUM ('ENTRY', 'EXIT', 'NEUTRAL');

ALTER TABLE "PlanTemplateStep" ADD COLUMN "direction" "StepDirection";

UPDATE "PlanTemplateStep" AS etape
SET "direction" = CASE modele."kind"
  WHEN 'ONBOARDING' THEN 'ENTRY'::"StepDirection"
  WHEN 'OFFBOARDING' THEN 'EXIT'::"StepDirection"
END
FROM "PlanTemplate" AS modele
WHERE modele."id" = etape."templateId";

ALTER TABLE "PlanTemplateStep" ALTER COLUMN "direction" SET NOT NULL;
