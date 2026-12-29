import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  REFUS_CONSTAT_SUR_UN_NEUTRE,
  REFUS_MODELE_SUPPRIME,
  REFUS_MODELE_SUPPRIME_PLAN_CONFIRME,
} from "@/core/libelle-dossier";
import { CLE_INCUBATEUR, proprietaireDeProfil } from "@/core/modele-plan";
import { prisma } from "@/lib/db";
import { executerPlan } from "@/lib/execution";
import { conditionDeConfirmation, REFUS_MODELE_PENDANT_UN_DEPART } from "@/lib/geste";
import {
  ajouterEtape,
  basculerAutorisation,
  creerModeleLibre,
  type EtapeSaisie,
  retirerEtape,
  supprimerModeleLibre,
} from "@/lib/modele-plan-edition";
import { politiqueJetable } from "@/test/politique-jetable";

/**
 * Un modèle libre, de sa création à son dernier pointage, contre une vraie base.
 *
 * Trois garanties ne tiennent qu'ici : les unicités sont des index partiels, les
 * compléments partent par une cascade, et le dossier survit à son modèle par une
 * relation qui se vide. Aucun double ne saurait les honorer.
 */

vi.mock("@/lib/session", async () => (await import("@/test/doubles/session")).sessionDe());
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

class Redirection extends Error {
  constructor(readonly vers: string) {
    super(vers);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (vers: string) => {
    throw new Redirection(vers);
  },
}));

/** Ce qu'un autre opérateur fait entre les lectures d'une ouverture et son écriture. */
let entreTemps: () => Promise<unknown> = async () => undefined;
vi.mock("@/lib/geste", async (original) => {
  const geste = await original<typeof import("@/lib/geste")>();
  return {
    ...geste,
    departOuvertSur: async (personId: string) => {
      await entreTemps();
      return geste.departOuvertSur(personId);
    },
  };
});

const { appliquerModele, ouvrirArrivee, ouvrirDepart } = await import("./actions");
const { annulerDossier, confirmerPlan, pointerEtape, recalculerPlan } = await import(
  "./[id]/actions"
);

politiqueJetable(
  "modele-libre-integration",
  `
version: 1
profiles:
  - key: developpeur
    label: Développement
    accesses: []
`,
);

const USERNAME = "lou.exemple";
const QUITTEE = "suivi-de-friche";
const REJOINTE = "carte-des-forets";

function formulaire(champs: Record<string, string | readonly string[]>): FormData {
  const donnees = new FormData();
  for (const [nom, valeur] of Object.entries(champs)) {
    for (const une of [valeur].flat()) {
      donnees.append(nom, une);
    }
  }
  return donnees;
}

function saisie(titre: string, sens: EtapeSaisie["sens"]): EtapeSaisie {
  return {
    titre,
    critere: `${titre}, constaté`,
    marcheASuivre: null,
    lien: null,
    acces: null,
    risque: "LOW",
    acteur: "OPERATOR",
    controleur: null,
    saisie: null,
    sens,
    remplaceePar: null,
    delai: null,
    responsable: null,
    nature: "ACTION",
  };
}

async function creer(nom: string): Promise<string> {
  const cree = await creerModeleLibre(nom);
  if (!cree.ok) {
    throw new Error(cree.erreur);
  }
  return cree.id;
}

const ajouter = async (
  proprietaire: string,
  libre: string,
  titre: string,
  sens: EtapeSaisie["sens"],
) => expect(await ajouterEtape(proprietaire, { libre }, saisie(titre, sens))).toEqual({ ok: true });

/** Rend l'adresse où l'action mène, ou lève sur un refus. */
async function menerA(
  action: typeof appliquerModele,
  champs: Record<string, string | readonly string[]>,
): Promise<string> {
  try {
    const { erreur } = (await action(null, formulaire({ username: USERNAME, ...champs }))) ?? {};
    throw new Error(`Refusé : ${erreur}`);
  } catch (cause) {
    if (cause instanceof Redirection) {
      return cause.vers;
    }
    throw cause;
  }
}

const idDe = (adresse: string) => (adresse.split("/").at(-1) ?? "").split("?")[0] as string;

const appliquer = async (champs: Record<string, string | readonly string[]>) =>
  idDe(await menerA(appliquerModele, champs));

const executerSansMasse = (planId: string) =>
  executerPlan(planId, {
    operateur: { username: "operatrice.exemple", voie: "ESPACE_MEMBRE" },
    masseConfirmee: false,
    maintenant: new Date(),
  });

const planCourant = (accessCaseId: string) =>
  prisma.plan.findFirstOrThrow({
    where: { accessCaseId, state: { notIn: ["EXPIRED", "STALE"] } },
    include: { steps: true },
  });

const titres = async (dossierId: string) =>
  (await planCourant(dossierId)).steps.map((etape) => `${etape.capability} ${etape.label}`).sort();

async function etapeDe(dossierId: string, titre: string): Promise<string> {
  const etape = (await planCourant(dossierId)).steps.find((une) => une.label === titre);
  if (!etape) {
    throw new Error(`Étape absente du plan : ${titre}`);
  }
  return etape.id;
}

beforeEach(async () => {
  await prisma.startup.createMany({
    data: [
      { ghid: QUITTEE, name: "Suivi de friche", incubatorGhid: "ademe" },
      { ghid: REJOINTE, name: "Carte des forêts", incubatorGhid: "ademe" },
    ],
  });
  await prisma.person.create({
    data: {
      username: USERNAME,
      fullname: "Lou Exemple",
      source: "BETA",
      startups: [QUITTEE],
    },
  });
});

describe("un modèle libre se compose", () => {
  it("se nomme une seule fois, se complète s'il l'autorise, et emporte ses compléments", async () => {
    const mobilite = await creer("  Changement   de startup ");
    expect(await prisma.planTemplate.findUniqueOrThrow({ where: { id: mobilite } })).toMatchObject({
      label: "Changement de startup",
      kind: "CUSTOM",
      ownerKey: CLE_INCUBATEUR,
      startupsMayExtend: false,
    });
    expect(await creerModeleLibre("changement de STARTUP")).toEqual({
      ok: false,
      erreur: "Un modèle s'appelle déjà « changement de STARTUP ». Choisissez un autre nom.",
    });
    // La base le tient aussi, deux créations simultanées passant la vérification ensemble.
    await expect(
      prisma.planTemplate.create({
        data: { kind: "CUSTOM", ownerKey: CLE_INCUBATEUR, label: "changement de STARTUP" },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
    expect(await creerModeleLibre("   ")).toEqual({
      ok: false,
      erreur: "Donnez un nom à ce modèle.",
    });

    // Un complément se range sous son modèle, une ligne par propriétaire.
    await ajouter(CLE_INCUBATEUR, mobilite, "Prévenir l'équipe", "NEUTRAL");
    expect(
      await ajouterEtape(QUITTEE, { libre: mobilite }, saisie("Rendre les clés", "EXIT")),
    ).toMatchObject({ ok: false });
    expect(await basculerAutorisation({ libre: mobilite }, true)).toEqual({ ok: true });
    await ajouter(QUITTEE, mobilite, "Rendre les clés", "EXIT");
    await ajouter(QUITTEE, mobilite, "Écrire la passation", "EXIT");
    await ajouter(proprietaireDeProfil("developpeur"), mobilite, "Relire le dépôt", "ENTRY");
    const autre = await creer("Congé long");
    // L'autorisation se règle modèle par modèle.
    const relais = saisie("Nommer un relais", "NEUTRAL");
    expect(await ajouterEtape(QUITTEE, { libre: autre }, relais)).toMatchObject({ ok: false });
    await basculerAutorisation({ libre: autre }, true);
    await ajouter(QUITTEE, autre, "Nommer un relais", "NEUTRAL");
    await basculerAutorisation({ libre: autre }, false);
    expect(await prisma.planTemplate.count({ where: { extendsId: mobilite } })).toBe(2);

    expect(
      await prisma.planTemplate.findMany({
        where: { extendsId: null },
        select: { label: true, startupsMayExtend: true },
        orderBy: { label: "asc" },
      }),
    ).toEqual([
      { label: "Changement de startup", startupsMayExtend: true },
      { label: "Congé long", startupsMayExtend: false },
    ]);

    expect(await supprimerModeleLibre(mobilite)).toEqual({ ok: true });
    expect(await supprimerModeleLibre(mobilite)).toMatchObject({ ok: false });
    // Le modèle voisin garde son complément.
    expect(await prisma.planTemplate.count()).toBe(2);
    expect(await prisma.planTemplateStep.count()).toBe(1);
  });

  it("garde une étape aux modèles système, dont le vide bloque une arrivée et aucun départ", async () => {
    const refusee = await ouvrirArrivee(null, formulaire({ username: USERNAME }));
    expect(refusee).toEqual({
      erreur:
        "Le modèle d'arrivée de l'incubateur ne contient aucune étape. Ajoutez-en une depuis la page Modèles, puis ouvrez cette arrivée.",
    });
    expect(await prisma.accessCase.count()).toBe(0);

    expect(await ajouterEtape(CLE_INCUBATEUR, "ONBOARDING", saisie("Accueillir", "ENTRY"))).toEqual(
      { ok: true },
    );
    const seule = await prisma.planTemplateStep.findFirstOrThrow();
    expect(await retirerEtape(seule.id)).toEqual({
      ok: false,
      erreur: expect.stringContaining("doit garder au moins une étape"),
    });

    // Une startup et un modèle libre se vident, eux.
    await basculerAutorisation("ONBOARDING", true);
    await ajouterEtape(QUITTEE, "ONBOARDING", saisie("Présenter la startup", "ENTRY"));
    const libre = await creer("Congé long");
    await ajouter(CLE_INCUBATEUR, libre, "Suspendre", "NEUTRAL");
    for (const title of ["Présenter la startup", "Suspendre"]) {
      const { id } = await prisma.planTemplateStep.findFirstOrThrow({ where: { title } });
      expect(await retirerEtape(id)).toEqual({ ok: true });
    }

    const arrivee = await menerA(ouvrirArrivee, {});
    await menerA(ouvrirDepart, {});
    expect(await prisma.accessCase.count()).toBe(2);

    // Deux retraits simultanés n'en laissent passer qu'un.
    await ajouterEtape(CLE_INCUBATEUR, "ONBOARDING", saisie("Présenter l'équipe", "ENTRY"));
    const deux = await prisma.planTemplateStep.findMany({
      where: { template: { ownerKey: CLE_INCUBATEUR, kind: "ONBOARDING" } },
    });
    expect(deux).toHaveLength(2);
    const retraits = await Promise.all(deux.map(({ id }) => retirerEtape(id)));
    expect(retraits.filter(({ ok }) => ok)).toHaveLength(1);
    expect(await prisma.planTemplateStep.count()).toBe(1);

    // Une arrivée déjà ouverte se rejoint, même si son modèle a perdu ses étapes.
    await prisma.planTemplateStep.deleteMany();
    expect(await menerA(ouvrirArrivee, {})).toBe(`${arrivee}?deja=1`);
  });
});

describe("un modèle libre s'applique", () => {
  let mobilite: string;

  beforeEach(async () => {
    mobilite = await creer("Changement de startup");
    await ajouter(CLE_INCUBATEUR, mobilite, "Prévenir l'équipe", "NEUTRAL");
    await ajouter(CLE_INCUBATEUR, mobilite, "Retirer du canal", "EXIT");
    await basculerAutorisation({ libre: mobilite }, true);
    for (const ghid of [QUITTEE, REJOINTE]) {
      await ajouter(ghid, mobilite, `Sortir de ${ghid}`, "EXIT");
      await ajouter(ghid, mobilite, `Entrer dans ${ghid}`, "ENTRY");
      await ajouter(ghid, mobilite, `Noter pour ${ghid}`, "NEUTRAL");
      // La même étape que l'incubateur, qui l'emporte.
      await ajouter(ghid, mobilite, "Retirer du canal", "EXIT");
    }
    await ajouter(proprietaireDeProfil("developpeur"), mobilite, "Relire le dépôt", "ENTRY");
  });

  it("refuse un modèle supprimé pendant que le dossier s'ouvre, sans rien ouvrir", async () => {
    entreTemps = () => supprimerModeleLibre(mobilite);
    try {
      expect(
        await appliquerModele(null, formulaire({ username: USERNAME, modele: mobilite })),
      ).toEqual({ erreur: expect.stringContaining("Ce modèle a été supprimé") });
    } finally {
      entreTemps = async () => undefined;
    }
    expect(await prisma.accessCase.count()).toBe(0);
  });

  it("prend les sorties de la startup quittée et les entrées de la rejointe, et les fige", async () => {
    const dossierId = await appliquer({
      modele: mobilite,
      quittee: QUITTEE,
      rejointe: REJOINTE,
      profil: ["developpeur"],
    });
    const attendus = [
      `grant Entrer dans ${REJOINTE}`,
      "grant Relire le dépôt",
      `neutral Noter pour ${QUITTEE}`,
      `neutral Noter pour ${REJOINTE}`,
      "neutral Prévenir l'équipe",
      "revoke Retirer du canal",
      `revoke Sortir de ${QUITTEE}`,
    ].sort();
    expect(await titres(dossierId)).toEqual(attendus);

    const dossier = await prisma.accessCase.findUniqueOrThrow({ where: { id: dossierId } });
    expect(dossier).toMatchObject({
      kind: "CUSTOM",
      state: "CONFIRMED",
      templateId: mobilite,
      templateLabel: "Changement de startup",
      leftStartup: QUITTEE,
      joinedStartup: REJOINTE,
      profileKeys: ["developpeur"],
    });

    // Un second envoi rend le même dossier, avec ses choix et non les nouveaux.
    const seconde = await menerA(appliquerModele, { modele: mobilite, quittee: REJOINTE });
    expect(seconde).toBe(`/dossiers/${dossierId}?deja=1`);
    expect(await titres(dossierId)).toEqual(attendus);

    // Une ouverture interrompue avant son plan se reprend sur les choix du dossier.
    await prisma.plan.deleteMany({ where: { accessCaseId: dossierId } });
    expect(await menerA(appliquerModele, { modele: mobilite, quittee: REJOINTE })).toBe(
      `/dossiers/${dossierId}?deja=1`,
    );
    expect(await titres(dossierId)).toEqual(attendus);

    // Un autre modèle s'applique en même temps à la même personne, sans les étapes que la
    // startup quittée a ajoutées au premier.
    const conge = await creer("Congé long");
    await ajouter(CLE_INCUBATEUR, conge, "Suspendre", "NEUTRAL");
    await basculerAutorisation({ libre: conge }, true);
    const second = await appliquer({ modele: conge, quittee: QUITTEE });
    expect(second).not.toBe(dossierId);
    expect(await titres(second)).toEqual(["neutral Suspendre"]);

    // Une fois annulé, le premier laisse la place à un nouveau.
    await annulerDossier(null, formulaire({ dossierId, motif: "changement d'avis" }));
    expect(await appliquer({ modele: mobilite })).not.toBe(dossierId);
  });

  it("prend sans choix les startups actuelles, et relit le modèle tant que rien n'est confirmé", async () => {
    const dossierId = await appliquer({ modele: mobilite });
    expect(await titres(dossierId)).toEqual(
      [
        `grant Entrer dans ${QUITTEE}`,
        `neutral Noter pour ${QUITTEE}`,
        "neutral Prévenir l'équipe",
        "revoke Retirer du canal",
        `revoke Sortir de ${QUITTEE}`,
      ].sort(),
    );

    // L'étape ajoutée au modèle rend le brouillon obsolète, puis le recalcul la prend.
    await ajouter(CLE_INCUBATEUR, mobilite, "Fêter le changement", "NEUTRAL");
    const brouillon = await planCourant(dossierId);
    expect(await confirmerPlan(null, formulaire({ planId: brouillon.id }))).toHaveProperty(
      "erreur",
    );
    expect(await recalculerPlan(null, formulaire({ planId: brouillon.id }))).toEqual({});
    expect(await titres(dossierId)).toContain("neutral Fêter le changement");

    const recalcule = await planCourant(dossierId);
    expect(await confirmerPlan(null, formulaire({ planId: recalcule.id }))).toEqual({});

    // Un neutre se déclare fait, et ne se constate pas.
    const neutre = await etapeDe(dossierId, "Prévenir l'équipe");
    for (const pointage of ["deja-present", "deja-absent"]) {
      expect(
        await pointerEtape(null, formulaire({ etapeId: neutre, pointage, note: "vu" })),
      ).toEqual({ erreur: REFUS_CONSTAT_SUR_UN_NEUTRE });
    }
    expect(
      await pointerEtape(null, formulaire({ etapeId: neutre, pointage: "fait", note: "dit" })),
    ).toEqual({});

    // Une sortie se constate absente alors que le dossier n'est pas un départ.
    const sortie = await etapeDe(dossierId, "Retirer du canal");
    expect(
      await pointerEtape(
        null,
        formulaire({ etapeId: sortie, pointage: "deja-present", note: "vu" }),
      ),
    ).toHaveProperty("erreur");
    expect(
      await pointerEtape(
        null,
        formulaire({ etapeId: sortie, pointage: "deja-absent", note: "vu" }),
      ),
    ).toEqual({});
  });

  it("refuse ce qui ne se calcule pas, sans rien ouvrir", async () => {
    const vide = await creer("Modèle vide");
    const refus: [Record<string, string>, string][] = [
      [{}, "Choisissez le modèle à appliquer."],
      [
        { modele: mobilite, quittee: QUITTEE, rejointe: QUITTEE },
        "Choisissez deux startups différentes, ou une seule des deux.",
      ],
      [
        { modele: "disparu" },
        "Ce modèle a été supprimé. Rechargez la page, puis choisissez-en un autre.",
      ],
      [
        { modele: vide },
        "Le modèle « Modèle vide » ne contient aucune étape. Ajoutez-en une avant de l'appliquer.",
      ],
      [
        { modele: mobilite, quittee: "jamais-vue" },
        "Une des startups choisies n'existe plus. Rechargez la page.",
      ],
    ];
    for (const [champs, erreur] of refus) {
      expect(await appliquerModele(null, formulaire({ username: USERNAME, ...champs }))).toEqual({
        erreur,
      });
    }

    // Un complément n'est pas un modèle, même désigné par son identifiant.
    const complement = await prisma.planTemplate.findFirstOrThrow({
      where: { extendsId: mobilite, ownerKey: QUITTEE },
    });
    expect(
      await appliquerModele(null, formulaire({ username: USERNAME, modele: complement.id })),
    ).toHaveProperty("erreur");
    expect(
      await appliquerModele(
        null,
        formulaire({ username: USERNAME, modele: mobilite, profil: ["inconnu"] }),
      ),
    ).toHaveProperty("erreur");
    expect(await prisma.accessCase.count()).toBe(0);
  });

  it("cède la place à un départ, et laisse pointer à la main", async () => {
    const enCours = await appliquer({ modele: mobilite });
    const { id: planId } = await planCourant(enCours);
    expect(await confirmerPlan(null, formulaire({ planId }))).toEqual({});

    const conge = await creer("Congé long");
    await ajouter(CLE_INCUBATEUR, conge, "Suspendre", "NEUTRAL");
    const brouillon = await appliquer({ modele: conge });

    // Le départ s'ouvre malgré les deux dossiers libres.
    const depart = idDe(await menerA(ouvrirDepart, {}));

    const tiers = await creer("Troisième modèle");
    await ajouter(CLE_INCUBATEUR, tiers, "Quelque chose", "NEUTRAL");
    expect(await appliquerModele(null, formulaire({ username: USERNAME, modele: tiers }))).toEqual({
      erreur: REFUS_MODELE_PENDANT_UN_DEPART,
    });
    expect(
      await confirmerPlan(null, formulaire({ planId: (await planCourant(brouillon)).id })),
    ).toEqual({ erreur: REFUS_MODELE_PENDANT_UN_DEPART });

    // La garde de la confirmation tient aussi dans son écriture.
    const confirmables = () =>
      prisma.plan.count({
        where: { accessCaseId: brouillon, state: "DRAFT", ...conditionDeConfirmation(brouillon) },
      });
    expect(await confirmables()).toBe(0);

    const executer = () => executerSansMasse(planId);
    expect((await executer()).refus).toBe(REFUS_MODELE_PENDANT_UN_DEPART);
    expect(
      await pointerEtape(
        null,
        formulaire({
          etapeId: await etapeDe(enCours, "Prévenir l'équipe"),
          pointage: "fait",
          note: "dit",
        }),
      ),
    ).toEqual({});

    await annulerDossier(null, formulaire({ dossierId: depart, motif: "erreur de personne" }));
    expect(await confirmables()).toBe(1);
    expect((await executer()).refus).not.toBe(REFUS_MODELE_PENDANT_UN_DEPART);
  });

  it("garde son nom et son plan quand le modèle disparaît, sans plus se recalculer", async () => {
    const dossierId = await appliquer({ modele: mobilite });
    const { id: premier } = await planCourant(dossierId);
    expect(await confirmerPlan(null, formulaire({ planId: premier }))).toEqual({});
    const conge = await creer("Congé long");
    await ajouter(CLE_INCUBATEUR, conge, "Suspendre", "NEUTRAL");
    const brouillon = await appliquer({ modele: conge });

    // Un plan repris ne s'annule plus : sans son modèle, il ne se confirmerait plus non plus.
    await prisma.plan.update({
      where: { id: premier },
      data: { expiresAt: new Date(Date.now() - 2 * 86_400_000) },
    });
    expect(await recalculerPlan(null, formulaire({ planId: premier }))).toEqual({});
    const { id: planId } = await planCourant(dossierId);
    expect(planId).not.toBe(premier);
    expect(await supprimerModeleLibre(mobilite)).toMatchObject({
      ok: false,
      erreur: expect.stringContaining("Confirmez-le, puis supprimez ce modèle."),
    });
    expect(await confirmerPlan(null, formulaire({ planId }))).toEqual({});

    expect(await supprimerModeleLibre(mobilite)).toEqual({ ok: true });
    expect(await supprimerModeleLibre(conge)).toEqual({ ok: true });

    expect(await prisma.accessCase.findUniqueOrThrow({ where: { id: dossierId } })).toMatchObject({
      templateId: null,
      templateLabel: "Changement de startup",
    });
    const sansModele = { erreur: REFUS_MODELE_SUPPRIME };
    const planDuBrouillon = formulaire({ planId: (await planCourant(brouillon)).id });
    expect(await confirmerPlan(null, planDuBrouillon)).toEqual(sansModele);
    expect(await recalculerPlan(null, planDuBrouillon)).toEqual(sansModele);

    expect(await recalculerPlan(null, formulaire({ planId }))).toEqual({
      erreur: REFUS_MODELE_SUPPRIME_PLAN_CONFIRME,
    });

    // Le plan confirmé reste à dérouler jusqu'au bout.
    expect((await executerSansMasse(planId)).refus).toBeUndefined();
    for (const etape of (await planCourant(dossierId)).steps) {
      expect(
        await pointerEtape(
          null,
          formulaire({ etapeId: etape.id, pointage: "fait", note: "terminé" }),
        ),
      ).toEqual({});
    }
    expect((await planCourant(dossierId)).state).toBe("EXECUTED");
  });
});
