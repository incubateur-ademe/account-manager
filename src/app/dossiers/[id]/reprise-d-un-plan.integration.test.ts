import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/db";
import { calculerPlan, enregistrerPlan, ouvrirDossier } from "@/lib/dossier";
import { politiqueJetable } from "@/test/politique-jetable";

/**
 * La reprise d'un plan confirmé, contre une vraie base.
 *
 * Le report se décide sur des clés et des paramètres relus de colonnes JSON, puis s'écrit
 * dans la transaction qui remplace le plan. Un double rendrait ces paramètres tels qu'il
 * les a reçus, dans leur ordre d'origine, et ne dirait rien de l'aller-retour.
 */

vi.mock("@/lib/session", async () => (await import("@/test/doubles/session")).sessionDe());
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { confirmerPlan, pointerEtape, recalculerPlan } = await import("./actions");

politiqueJetable("reprise-integration");

const USERNAME = "nour.exemple";
const OPERATRICE = "operatrice.exemple";
const COLLEGUE = "collegue.exemple";
const JOUR = 24 * 60 * 60_000;

const ilYA = (jours: number) => new Date(Date.now() - jours * JOUR);

function formulaire(champs: Record<string, string>): FormData {
  const donnees = new FormData();
  for (const [nom, valeur] of Object.entries(champs)) {
    donnees.set(nom, valeur);
  }
  return donnees;
}

async function semer(): Promise<string> {
  const personne = await prisma.person.create({
    data: { username: USERNAME, fullname: "Nour Exemple", source: "BETA" },
  });
  const organisation = await prisma.resource.create({
    data: { provider: "github", externalId: "incubateur-ademe", label: "Organisation" },
  });
  await prisma.externalIdentity.create({
    data: {
      provider: "github",
      externalId: "cpt-1",
      handle: "cpt-1",
      matchMethod: "GITHUB_LOGIN",
      personId: personne.id,
      grants: { create: { role: "member", resourceId: organisation.id } },
    },
  });
  await prisma.planTemplate.create({
    data: {
      ownerKey: "*incubateur",
      kind: "OFFBOARDING",
      steps: {
        create: [
          {
            key: "passation",
            position: 1,
            title: "Organiser la passation",
            runbook: "Lister les sujets en cours.",
            doneWhen: "La passation est écrite",
          },
          {
            key: "materiel",
            position: 2,
            title: "Récupérer le matériel",
            doneWhen: "Le matériel est rendu",
          },
        ],
      },
    },
  });
  return personne.id;
}

async function confirmerUnDepart(personId: string, le: Date): Promise<string> {
  const dossier = await ouvrirDossier(personId, "OFFBOARDING", null);
  const calcule = await calculerPlan("OFFBOARDING", personId, USERNAME, le);
  const planId = await enregistrerPlan(
    { kind: "OFFBOARDING", accessCaseId: dossier.id },
    calcule,
    OPERATRICE,
    le,
  );
  await prisma.plan.update({
    where: { id: planId },
    data: {
      state: "EXECUTING",
      confirmedAt: le,
      confirmedBy: OPERATRICE,
      confirmedDigest: calcule.empreinte,
      confirmedReads: {
        identites: [...(calcule.lus?.identites ?? [])],
        acces: [...(calcule.lus?.acces ?? [])],
        references: [...(calcule.lus?.references ?? [])],
      },
    },
  });
  await prisma.accessCase.update({ where: { id: dossier.id }, data: { state: "CONFIRMED" } });
  return planId;
}

const etapesDe = (planId: string) =>
  prisma.planStep.findMany({ where: { planId }, orderBy: { ordre: "asc" } });

async function etape(planId: string, critere: { titre: string } | { systeme: string }) {
  const trouvee = (await etapesDe(planId)).find((candidate) =>
    "titre" in critere
      ? candidate.template !== null && candidate.label.includes(critere.titre)
      : candidate.template === null && candidate.systemKey === critere.systeme,
  );
  if (!trouvee) {
    throw new Error(`Aucune étape pour ${JSON.stringify(critere)}`);
  }
  return trouvee;
}

describe("un plan confirmé se reprend une fois périmé", () => {
  let personId = "";
  beforeEach(async () => {
    personId = await semer();
  });

  it("garde les étapes de modèle déjà faites et remet le reste à faire", async () => {
    // Given un départ confirmé il y a dix jours, une étape de modèle et une étape GitHub
    // déjà cochées par une collègue,
    const pointeeLe = ilYA(8);
    const ancienId = await confirmerUnDepart(personId, ilYA(10));
    const passation = await etape(ancienId, { titre: "passation" });
    const github = await etape(ancienId, { systeme: "github" });
    await prisma.planStep.updateMany({
      where: { id: { in: [passation.id, github.id] } },
      data: { state: "SUCCEEDED", declaredBy: COLLEGUE, executedAt: pointeeLe },
    });

    // When une opératrice le recalcule,
    expect(await recalculerPlan(null, formulaire({ planId: ancienId }))).toEqual({});

    // Then l'ancien plan est remplacé par un brouillon,
    const plans = await prisma.plan.findMany();
    expect(plans).toHaveLength(2);
    expect(plans.find(({ id }) => id === ancienId)?.state).toBe("EXPIRED");
    const nouveau = plans.find(({ id }) => id !== ancienId);
    expect(nouveau).toMatchObject({ state: "DRAFT", confirmedAt: null });
    const nouveauId = nouveau?.id ?? "";

    // Then l'étape de modèle cochée garde son auteur et sa date,
    expect(await etape(nouveauId, { titre: "passation" })).toMatchObject({
      state: "SUCCEEDED",
      declaredBy: COLLEGUE,
      executedAt: pointeeLe,
    });
    // Then celle qui restait à faire le reste, et l'accès GitHub, toujours constaté, revient.
    expect((await etape(nouveauId, { titre: "matériel" })).state).toBe("PENDING");
    expect(await etape(nouveauId, { systeme: "github" })).toMatchObject({
      state: "PENDING",
      declaredBy: null,
      executedAt: null,
    });

    // Then un pointage envoyé depuis un écran resté sur l'ancien plan est refusé.
    const materiel = await etape(ancienId, { titre: "matériel" });
    const tardif = await pointerEtape(
      null,
      formulaire({ etapeId: materiel.id, pointage: "fait", note: "rendu" }),
    );
    expect(tardif.erreur).toBeTruthy();
    expect((await etape(ancienId, { titre: "matériel" })).state).toBe("PENDING");
    expect((await prisma.plan.findUniqueOrThrow({ where: { id: ancienId } })).state).toBe(
      "EXPIRED",
    );
  });

  it("remet à faire une étape dont le modèle a changé", async () => {
    // Given un départ périmé dont la passation est cochée,
    const ancienId = await confirmerUnDepart(personId, ilYA(10));
    const passation = await etape(ancienId, { titre: "passation" });
    await prisma.planStep.update({
      where: { id: passation.id },
      data: { state: "SUCCEEDED", declaredBy: COLLEGUE, executedAt: ilYA(8) },
    });

    // When le modèle demande autre chose sous la même clé, puis que le plan est repris,
    await prisma.planTemplateStep.updateMany({
      where: { key: "passation" },
      data: { doneWhen: "La passation est relue par l'équipe" },
    });
    expect(await recalculerPlan(null, formulaire({ planId: ancienId }))).toEqual({});

    // Then ce qui a été coché ne vaut plus pour ce qui est demandé.
    const nouveau = await prisma.plan.findFirstOrThrow({ where: { state: "DRAFT" } });
    expect(await etape(nouveau.id, { titre: "passation" })).toMatchObject({
      state: "PENDING",
      declaredBy: null,
    });
  });

  it("refuse de reprendre un plan qui partirait encore", async () => {
    // Given un départ confirmé la veille, et toujours conforme à ce qui est observé,
    const planId = await confirmerUnDepart(personId, ilYA(1));

    // When on demande à le recalculer,
    const refus = await recalculerPlan(null, formulaire({ planId }));

    // Then rien n'est remplacé.
    expect(refus.erreur).toContain("rien à recalculer");
    expect(await prisma.plan.count()).toBe(1);
    expect((await prisma.plan.findUniqueOrThrow({ where: { id: planId } })).state).toBe(
      "EXECUTING",
    );
  });

  it("dit exécuté un brouillon dont tout est déjà fait quand on le confirme", async () => {
    // Given un plan repris dont plus aucune étape n'est à faire,
    const ancienId = await confirmerUnDepart(personId, ilYA(10));
    expect(await recalculerPlan(null, formulaire({ planId: ancienId }))).toEqual({});
    const { id: planId } = await prisma.plan.findFirstOrThrow({ where: { state: "DRAFT" } });
    await prisma.planStep.updateMany({ where: { planId }, data: { state: "ALREADY_ABSENT" } });

    // When une opératrice le confirme,
    expect(await confirmerPlan(null, formulaire({ planId }))).toEqual({});

    // Then il est exécuté, aucun pointage ne restant pour le faire avancer.
    expect(await prisma.plan.findUniqueOrThrow({ where: { id: planId } })).toMatchObject({
      state: "EXECUTED",
      confirmedBy: OPERATRICE,
    });
  });
});
