-- Un dossier porte desormais une liste de profils. La cle deja figee est recopiee avant
-- que sa colonne disparaisse : un plan ouvert se recalcule sur elle.
ALTER TABLE "AccessCase" ADD COLUMN "profileKeys" TEXT[] DEFAULT ARRAY[]::TEXT[];

UPDATE "AccessCase" SET "profileKeys" = ARRAY["profileKey"] WHERE "profileKey" IS NOT NULL;

ALTER TABLE "AccessCase" DROP COLUMN "profileKey";
