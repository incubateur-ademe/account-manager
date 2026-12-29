import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleDAccesDeProfil } from "@/core/acces-modele";
import { CLE_INCUBATEUR } from "@/core/modele-plan";
import { prisma } from "@/lib/db";
import { executerPlan } from "@/lib/execution";
import {
  ajouterEtape,
  basculerAutorisation,
  creerModeleLibre,
  type EtapeSaisie,
} from "@/lib/modele-plan-edition";
import { retraitsDuModele } from "@/lib/retrait";
import { politiqueJetable } from "@/test/politique-jetable";

/**
 * Les accès d'un modèle libre, de leur choix à leur retrait, contre une vraie base.
 *
 * Ce qui se propose dépend de quatre relations (l'identité, l'accès, la ressource et son
 * rattachement à une startup) dont l'une seule de travers fait retirer le mauvais accès.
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

const { appliquerModele } = await import("./actions");
const { confirmerPlan, recalculerPlan } = await import("./[id]/actions");

politiqueJetable(
  "acces-de-modele-integration",
  `
version: 1
profiles:
  - key: developpeur
    label: Développement
    accesses:
      - system: github
        scope:
          organisation: incubateur-ademe
          role: member
`,
);

const USERNAME = "lou.exemple";
const QUITTEE = "suivi-de-friche";
const REJOINTE = "carte-des-forets";
const MEMBRE = { organisation: "incubateur-ademe", role: "member" };
const CLE_GITHUB = cleDAccesDeProfil("developpeur", "github", MEMBRE);

type Action = (
  precedent: null,
  formData: FormData,
) => Promise<{ erreur?: string | undefined } | null>;

function formulaire(champs: Record<string, string | readonly string[]>): FormData {
  const donnees = new FormData();
  for (const [nom, valeur] of Object.entries(champs)) {
    for (const une of [valeur].flat()) {
      donnees.append(nom, une as string);
    }
  }
  return donnees;
}

/** Où mène l'action : l'adresse de sa redirection, ou le motif de son refus. */
async function issueDe(champs: Record<string, string | readonly string[]>): Promise<string> {
  try {
    const rendu = await (appliquerModele as Action)(
      null,
      formulaire({ username: USERNAME, ...champs }),
    );
    return `refus: ${rendu?.erreur}`;
  } catch (cause) {
    if (cause instanceof Redirection) {
      return cause.vers;
    }
    throw cause;
  }
}

async function appliquer(champs: Record<string, string | readonly string[]>): Promise<string> {
  const vers = await issueDe({ choisi: "1", ...champs });
  expect(vers).toMatch(/^\/dossiers\//);
  return (vers.split("/").at(-1) ?? "").split("?")[0] as string;
}

const planCourant = (accessCaseId: string) =>
  prisma.plan.findFirstOrThrow({
    where: { accessCaseId, state: { notIn: ["EXPIRED", "STALE"] } },
    include: { steps: true },
  });

const etapesDe = async (dossierId: string) =>
  (await planCourant(dossierId)).steps
    .map(({ capability, systemKey, action }) => `${capability} ${systemKey} ${action}`)
    .sort();

const etape = (saisie: Partial<EtapeSaisie>): EtapeSaisie => ({
  titre: "Prévenir l'équipe",
  critere: "L'équipe a répondu",
  marcheASuivre: null,
  lien: null,
  acces: null,
  risque: "LOW",
  acteur: "OPERATOR",
  controleur: null,
  saisie: null,
  sens: "NEUTRAL",
  remplaceePar: null,
  delai: null,
  responsable: null,
  nature: "ACTION",
  ...saisie,
});

async function modeleLibre(...etapes: Partial<EtapeSaisie>[]): Promise<string> {
  const cree = await creerModeleLibre(`Changer d'équipe ${randomUUID()}`);
  if (!cree.ok) {
    throw new Error(cree.erreur);
  }
  for (const une of etapes) {
    expect(await ajouterEtape(CLE_INCUBATEUR, { libre: cree.id }, etape(une))).toEqual({
      ok: true,
    });
  }
  return cree.id;
}

/** Un accès de la personne, rattaché ou non à la startup qu'elle quitte. */
async function semerAcces(
  application: string,
  {
    matchMethod = "EMAIL_EXACT",
    rattachee = false,
    role = "collaborator",
    provider = "scalingo",
    url = null as string | null,
  } = {},
): Promise<string> {
  const identite = { provider, externalId: `us-${matchMethod}` };
  await prisma.externalIdentity.upsert({
    where: { provider_externalId: identite },
    update: {},
    create: {
      ...identite,
      handle: "lou",
      matchMethod: matchMethod as "EMAIL_EXACT" | "DECLARED" | "HEURISTIC",
      person: { connect: { username: USERNAME } },
    },
  });
  const nommee = { provider, externalId: application };
  const ressource = await prisma.resource.upsert({
    where: { provider_externalId: nommee },
    update: {},
    create: { ...nommee, label: `${application}, osc-fr1`, url },
  });
  if (rattachee) {
    await prisma.resourceAssignment.create({
      data: { resourceId: ressource.id, startupGhid: QUITTEE, createdBy: "operatrice.exemple" },
    });
  }
  const grant = await prisma.accessGrant.create({
    data: {
      role,
      externalIdentity: { connect: { provider_externalId: identite } },
      resource: { connect: { id: ressource.id } },
    },
  });
  return grant.id;
}

beforeEach(async () => {
  await prisma.startup.createMany({
    data: [
      { ghid: QUITTEE, name: "Suivi de friche", incubatorGhid: "ademe" },
      { ghid: REJOINTE, name: "Carte des forêts", incubatorGhid: "ademe" },
    ],
  });
  await prisma.person.create({
    data: { username: USERNAME, fullname: "Lou Exemple", source: "BETA", startups: [QUITTEE] },
  });
});

describe("Les accès d'un modèle libre", () => {
  it("fait choisir les retraits, et ne retire que l'accès coché", async () => {
    const modele = await modeleLibre(
      { titre: "Retirer les accès", sens: "EXIT", acces: { sens: "EXIT", systeme: null } },
      {},
    );
    const rattache = await semerAcces("friche-prod", { rattachee: true });
    const garde = await semerAcces("friche-prod", { role: "owner" });
    await semerAcces("outil-commun");
    const devine = await semerAcces("friche-devinee", {
      matchMethod: "HEURISTIC",
      rattachee: true,
    });
    const demande = { modele, quittee: QUITTEE, rejointe: REJOINTE };

    // Tant que rien n'a été choisi, aucun dossier ne s'ouvre.
    expect(await issueDe(demande)).toMatch(/^\/personnes\/lou\.exemple\/modele\?/);
    expect(await prisma.accessCase.count()).toBe(0);

    // Un compte rapproché par ressemblance ne se retire pas, même en forgeant le formulaire.
    expect(await issueDe({ ...demande, choisi: "1", retrait: devine })).toContain(
      "n'est plus proposé",
    );
    expect(await prisma.accessCase.count()).toBe(0);

    const dossier = await appliquer({ ...demande, retrait: rattache });
    const retraits = (await planCourant(dossier)).steps.filter(
      ({ systemKey }) => systemKey === "scalingo",
    );
    expect(retraits).toHaveLength(1);
    expect(retraits[0]).toMatchObject({
      capability: "revoke",
      action: "retirer-des-collaborateurs",
      params: expect.objectContaining({
        ressource: "friche-prod",
        compteRetire: "us-EMAIL_EXACT",
        roleRetire: "collaborator",
        rolesGardes: '["owner"]',
      }),
    });
    const { id: planId } = await planCourant(dossier);
    expect(await (confirmerPlan as Action)(null, formulaire({ planId }))).toEqual({});
    expect((await planCourant(dossier)).confirmedReads).toMatchObject({
      acces: expect.arrayContaining([rattache, garde]),
    });
    expect(await prisma.accessGrant.count({ where: { vanishedAt: null } })).toBe(4);
  });

  it("retire deux comptes de la même application, et refuse de rouvrir ce qu'il retire", async () => {
    const modele = await modeleLibre({
      titre: "Retirer les accès",
      sens: "EXIT",
      acces: { sens: "EXIT", systeme: null },
    });
    const comptes = [
      await semerAcces("friche-prod"),
      await semerAcces("friche-prod", { matchMethod: "DECLARED" }),
    ];
    const membre = await semerAcces("incubateur-ademe", { provider: "github", role: "member" });
    const contraire = { modele, profil: "developpeur", choisi: "1", acces: CLE_GITHUB };

    expect(await issueDe({ ...contraire, retrait: membre })).toMatch(
      /^refus: .*le même plan retire l'accès à incubateur-ademe/su,
    );

    // Notion ne nomme pas ce qu'il ouvre : la collision se retient faute de pouvoir l'écarter.
    const notion = await modeleLibre(
      {
        titre: "Ouvrir Notion",
        sens: "ENTRY",
        acces: { sens: "ENTRY", systeme: "notion", scope: {} },
      },
      {
        titre: "Fermer Notion",
        sens: "EXIT",
        acces: { sens: "EXIT", systeme: "notion" },
      },
    );
    const invite = await semerAcces("espace-de-travail", { provider: "notion" });
    expect(await issueDe({ modele: notion, choisi: "1", retrait: invite })).toMatch(
      /^refus: .*le même plan retire l'accès à espace-de-travail/su,
    );
    expect(await prisma.accessCase.count()).toBe(0);

    const dossier = await appliquer({ ...contraire, retrait: comptes });
    const retraits = (await planCourant(dossier)).steps.filter(
      ({ capability }) => capability === "revoke",
    );
    expect(new Set(retraits.map(({ idempotencyKey }) => idempotencyKey)).size).toBe(2);

    // Le dossier déjà ouvert ne prend pas de nouveaux choix, et il faut le dire.
    const perdu = /^refus: .*déjà ouvert.*n'ont pas été enregistrés/su;
    expect(await issueDe({ modele, choisi: "1", retrait: comptes })).toMatch(perdu);
    expect(await prisma.accessCase.count()).toBe(1);

    // Deux envois simultanés : un seul ouvre le dossier, l'autre apprend que ses choix sont perdus.
    await prisma.accessCase.deleteMany();
    const issues = await Promise.all(
      comptes.map((retrait) => issueDe({ modele, choisi: "1", retrait })),
    );
    expect(issues.sort()).toEqual([
      expect.stringMatching(/^\/dossiers\//),
      expect.stringMatching(perdu),
    ]);
  });

  it("refuse d'ouvrir une équipe que le même plan retire, ou dont il retire l'organisation", async () => {
    // Given un modèle qui ouvre une équipe, et retire un accès GitHub au choix
    const modele = await modeleLibre(
      {
        titre: "Rejoindre l'équipe",
        sens: "ENTRY",
        acces: { sens: "ENTRY", systeme: "github", scope: { ...MEMBRE, equipe: "coeur" } },
      },
      {
        titre: "Quitter GitHub",
        sens: "EXIT",
        acces: { sens: "EXIT", systeme: "github" },
      },
    );

    // Given trois accès relevés : l'équipe visée sous son numéro, une autre équipe, l'organisation
    const github = { provider: "github", role: "member" };
    const equipes = "https://github.com/orgs/incubateur-ademe/teams";
    const visee = await semerAcces("incubateur-ademe#77", { ...github, url: `${equipes}/coeur` });
    const autre = await semerAcces("incubateur-ademe#78", { ...github, url: `${equipes}/design` });
    const organisation = await semerAcces("incubateur-ademe", github);

    // Then l'équipe visée se reconnaît à son adresse, et l'organisation emporte ses équipes
    for (const [retrait, nom] of [
      [visee, "incubateur-ademe#77"],
      [organisation, "incubateur-ademe"],
    ] as const) {
      expect(await issueDe({ modele, choisi: "1", retrait })).toMatch(
        new RegExp(`^refus: .*le même plan retire l'accès à ${nom},`, "su"),
      );
    }
    expect(await prisma.accessCase.count()).toBe(0);

    // Then quitter une autre équipe s'applique
    const dossier = await appliquer({ modele, retrait: autre });
    const [entree, sortie] = (await planCourant(dossier)).steps.sort((a, b) =>
      a.capability.localeCompare(b.capability),
    );
    expect(entree?.params).toMatchObject({ equipe: "coeur" });
    expect(sortie?.params).toMatchObject({ equipe: "78" });
  });

  it("nomme l'étape dont l'accès à risque élevé n'a pas d'échéance", async () => {
    const modele = await modeleLibre({
      titre: "Confier l'administration",
      sens: "ENTRY",
      acces: { sens: "ENTRY", systeme: "github", scope: null },
    });
    const { key } = await prisma.planTemplateStep.findFirstOrThrow();

    expect(
      await issueDe({
        modele,
        choisi: "1",
        [`scope:${key}`]: "organisation: incubateur-ademe\nrole: admin",
      }),
    ).toMatch(/^refus: .*Confier l'administration.*échéance/su);
    expect(await prisma.accessCase.count()).toBe(0);
  });

  it("ne reprend au recalcul que les accès encore retirables, et ceux que le plan confirmé a lus", async () => {
    const choisi = await semerAcces("friche-prod");
    const devine = await semerAcces("friche-devinee", { matchMethod: "HEURISTIC" });
    const autrui = await prisma.accessGrant.create({
      data: {
        role: "collaborator",
        externalIdentity: {
          create: {
            provider: "scalingo",
            externalId: "us-autre",
            handle: "sam",
            matchMethod: "EMAIL_EXACT",
            person: {
              create: { username: "sam.exemple", fullname: "Sam Exemple", source: "BETA" },
            },
          },
        },
        resource: {
          connect: { provider_externalId: { provider: "scalingo", externalId: "friche-prod" } },
        },
      },
    });
    const { id: personId } = await prisma.person.findUniqueOrThrow({
      where: { username: USERNAME },
    });
    const retirer = (systeme: string | null, lus?: { identites: string[]; acces: string[] }) =>
      retraitsDuModele(
        personId,
        USERNAME,
        [choisi, devine, autrui.id],
        [{ cle: "retrait", titre: "Retirer les accès", acces: { sens: "EXIT", systeme } }],
        lus,
      );

    const calcul = await retirer(null);
    expect(calcul.etapes.map(({ params }) => params["ressource"])).toEqual(["friche-prod"]);
    expect(calcul.lus.acces).toEqual([choisi]);
    expect((await retirer("scalingo")).etapes).toEqual(calcul.etapes);
    expect((await retirer("github")).etapes).toEqual([]);

    await prisma.accessGrant.updateMany({ data: { vanishedAt: new Date() } });
    expect((await retirer(null)).etapes).toEqual([]);
    const { identites, acces } = calcul.lus;
    expect((await retirer(null, { identites: [...identites], acces: [...acces] })).etapes).toEqual(
      calcul.etapes,
    );
  });

  it("n'ouvre aucun accès de profil sans qu'il soit coché, et garde ce choix au recalcul", async () => {
    const modele = await modeleLibre({});
    const demande = { modele, profil: "developpeur" };
    expect(await issueDe(demande)).toContain("/modele?");

    const sans = await appliquer(demande);
    expect((await etapesDe(sans)).filter((une) => une.startsWith("grant"))).toEqual([]);
    const empreinteSans = (await planCourant(sans)).planDigest;
    await prisma.accessCase.deleteMany();

    const avec = await appliquer({ ...demande, acces: CLE_GITHUB });
    const ouvertures = (await etapesDe(avec)).filter((une) => une.startsWith("grant github"));
    expect(ouvertures).toHaveLength(1);
    const plan = await planCourant(avec);
    expect(plan.planDigest).not.toBe(empreinteSans);

    // Le modèle bouge : le recalcul reprend l'accès coché sans le redemander.
    expect(await ajouterEtape(CLE_INCUBATEUR, { libre: modele }, etape({ titre: "Bis" }))).toEqual({
      ok: true,
    });
    expect(await (recalculerPlan as Action)(null, formulaire({ planId: plan.id }))).toEqual({});
    const recalcule = await etapesDe(avec);
    expect(recalcule).toHaveLength(plan.steps.length + 1);
    expect(recalcule).toContain(ouvertures[0]);

    const { id } = await planCourant(avec);
    expect(await (confirmerPlan as Action)(null, formulaire({ planId: id }))).toEqual({});

    // Une ouverture devenue refusée ne change pas l'empreinte confirmée, et arrête l'exécution.
    const sansScope = etape({
      titre: "Ouvrir une autre organisation",
      sens: "ENTRY",
      acces: { sens: "ENTRY", systeme: "github", scope: null },
    });
    expect(await ajouterEtape(CLE_INCUBATEUR, { libre: modele }, sansScope)).toEqual({ ok: true });
    expect(
      await executerPlan(id, {
        operateur: { username: "operatrice.exemple", voie: "ESPACE_MEMBRE" },
        masseConfirmee: true,
        maintenant: new Date(),
      }),
    ).toMatchObject({ refus: expect.stringContaining("aucun périmètre n'a été choisi") });
  });

  it("demande le scope laissé à l'application, et le refuse illisible ou vide", async () => {
    const modele = await modeleLibre({
      titre: "Ouvrir l'organisation",
      sens: "ENTRY",
      acces: { sens: "ENTRY", systeme: "github", scope: null },
    });
    const { key } = await prisma.planTemplateStep.findFirstOrThrow({
      where: { title: "Ouvrir l'organisation" },
    });
    const champ = `scope:${key}`;

    expect(await issueDe({ modele })).toContain("/modele?");
    for (const saisie of ["", "n'importe quoi", "organisation: incubateur-ademe\nrole: roi"]) {
      expect(await issueDe({ modele, choisi: "1", [champ]: saisie })).toMatch(/^refus: /);
    }
    expect(await prisma.accessCase.count()).toBe(0);

    const dossier = await appliquer({
      modele,
      [champ]: "organisation: incubateur-ademe\nrole: member",
    });
    expect((await etapesDe(dossier)).filter((une) => une.startsWith("grant github"))).toHaveLength(
      1,
    );

    // Une étape ajoutée depuis laisse son scope ouvert : le recalcul refuse, il ne l'omet pas.
    const sansScope = etape({
      titre: "Ouvrir une autre organisation",
      sens: "ENTRY",
      acces: { sens: "ENTRY", systeme: "github", scope: null },
    });
    expect(await ajouterEtape(CLE_INCUBATEUR, { libre: modele }, sansScope)).toEqual({ ok: true });
    const { id: planId } = await planCourant(dossier);
    expect(await (recalculerPlan as Action)(null, formulaire({ planId }))).toEqual({
      erreur: expect.stringContaining("aucun périmètre n'a été choisi"),
    });
    // L'étape refusée manque au plan sans changer son empreinte : rien d'autre ne l'arrêterait.
    expect(await (confirmerPlan as Action)(null, formulaire({ planId }))).toEqual({
      erreur: expect.stringContaining("aucun périmètre n'a été choisi"),
    });
  });

  it("refuse un accès hors de l'incubateur, hors d'un modèle libre, ou que l'outil n'ouvre pas", async () => {
    const libre = { libre: await modeleLibre() };
    await basculerAutorisation(libre, true);
    const ouvrir = (systeme: string, scope: Record<string, unknown> | null = MEMBRE) =>
      etape({ sens: "ENTRY", acces: { sens: "ENTRY", systeme, scope } });

    const refus = await Promise.all([
      ajouterEtape(QUITTEE, libre, ouvrir("github")),
      ajouterEtape(CLE_INCUBATEUR, "ONBOARDING", ouvrir("github")),
      ajouterEtape(CLE_INCUBATEUR, libre, { ...ouvrir("github"), sens: "EXIT" }),
      ajouterEtape(CLE_INCUBATEUR, libre, ouvrir("systeme-inconnu")),
      ajouterEtape(CLE_INCUBATEUR, libre, ouvrir("github", { ...MEMBRE, role: "roi" })),
      ajouterEtape(CLE_INCUBATEUR, libre, { ...ouvrir("github"), acteur: "SUBJECT" }),
      ajouterEtape(CLE_INCUBATEUR, libre, { ...ouvrir("github"), controleur: "OPERATOR" }),
      ajouterEtape(CLE_INCUBATEUR, libre, {
        ...ouvrir("github"),
        marcheASuivre: "Écrire",
        delai: 2,
      }),
      ajouterEtape(CLE_INCUBATEUR, libre, { ...ouvrir("github"), nature: "NOTIFICATION" }),
    ]);
    expect(refus.map((un) => (un.ok ? "accepté" : un.erreur))).toEqual([
      expect.stringContaining("Seule une étape de l'incubateur"),
      expect.stringContaining("Seule une étape de l'incubateur"),
      expect.stringContaining("diffèrent"),
      expect.stringContaining("n'est pas dans la liste"),
      expect.stringContaining("ne peut pas être ouvert"),
      expect.stringContaining("sans contrôleur"),
      expect.stringContaining("sans contrôleur"),
      expect.stringContaining("un accès : la marche à suivre et le délai."),
      expect.stringContaining("un accès : la nature."),
    ]);
    expect(await prisma.planTemplateStep.count()).toBe(0);
  });
});
