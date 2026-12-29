import { beforeEach, describe, expect, it, vi } from "vitest";

import { accesRetireEcrit } from "@/core/acces-retire";
import { FOURNISSEUR_PERIMETRE } from "@/core/collecte";
import { MISE_EN_SERVICE_DES_ARRIVEES } from "@/core/constat";
import type { Derogation } from "@/core/derogation";
import type { IncubatorStartup } from "@/lib/espace-membre";
import { type PersonneAvantArrivee, syncConstats } from "@/lib/sync/constats";

interface ConstatEnBase {
  id: string;
  kind: string;
  dedupKey: string;
  openedAt: Date;
  closedAt: Date | null;
  closeReason: string | null;
  closedBy: string | null;
}

interface PlanEnBase {
  kind: string;
  state: string;
  caseKind: string;
  username: string;
  confirmedAt: Date | null;
  steps: { executedAt: Date | null }[];
}

/** Une fiche telle que la base la porte : les deux chemins de lecture y puisent. */
interface FicheEnBase {
  username: string;
  firstSeenAt: Date;
  returnedAt: Date | null;
  /** Les systèmes où un compte de la personne est encore observé. */
  comptes: string[];
  /** Les accès encore vivants, quand le scénario les distingue. */
  acces?: { provider: string; ressource: string; role: string; compte?: string; url?: string }[];
}

interface EtapeEnBase {
  label: string;
  systemKey: string;
  state: string;
  validation: string;
  executedAt: Date | null;
  confirmedAt?: Date;
  caseKind: string;
  caseState: string;
  username: string;
  /** Un geste hors dossier n'a pas de dossier : son plan porte la personne visée. */
  ancrage?: "geste";
  /** Ce que l'étape ouvre et qu'aucun relevé ne rendra jamais. */
  engagementKey?: string;
  /** Par défaut, ce que le type du dossier ou du geste laisse attendre. */
  capability?: string;
  action?: string;
  params?: Record<string, unknown>;
  /** Par défaut, un seul dossier par type et par personne. */
  dossier?: string;
}

const COMPTE_PAR_DEFAUT = "compte-1";

/** Une identité par compte nommé dans les accès, ou une seule quand aucun ne l'est. */
const identitesDe = (fiche: FicheEnBase): { provider: string; externalId: string }[] =>
  fiche.comptes.flatMap((provider) => {
    const comptes = (fiche.acces ?? [])
      .filter((acces) => acces.provider === provider)
      .map(({ compte }) => compte ?? COMPTE_PAR_DEFAUT);
    return [...new Set(comptes.length > 0 ? comptes : [COMPTE_PAR_DEFAUT])].map((externalId) => ({
      provider,
      externalId,
    }));
  });

const capaciteDe = (etape: EtapeEnBase): string =>
  etape.capability ?? (etape.caseKind === "OFFBOARDING" ? "revoke" : "grant");

/** Une personne n'a ici qu'un dossier par type : l'étape et le plan s'y retrouvent. */
const dossierDe = (ligne: { caseKind: string; username: string }): string =>
  `${ligne.caseKind}:${ligne.username}`;

interface RunEnBase {
  provider: string;
  capability: string;
  startedAt: Date;
  itemsSeen: number;
}

interface FiltreConstats {
  kind: { in: string[] };
  closedAt?: null | { not: null };
  closedBy?: { not: null };
}

const base = vi.hoisted(() => ({
  constats: [] as ConstatEnBase[],
  plans: [] as PlanEnBase[],
  fiches: [] as FicheEnBase[],
  etapes: [] as EtapeEnBase[],
  relectures: [] as { provider: string; startedAt: Date }[],
  runs: [] as RunEnBase[],
  journal: [] as { action: string; targetId: string | null }[],
}));

vi.mock("@/lib/db", async () => {
  const correspond = (constat: ConstatEnBase, where: FiltreConstats): boolean => {
    if (!where.kind.in.includes(constat.kind)) {
      return false;
    }
    if (where.closedAt === null && constat.closedAt !== null) {
      return false;
    }
    if (where.closedAt !== null && where.closedAt !== undefined && constat.closedAt === null) {
      return false;
    }
    if (where.closedBy !== undefined && constat.closedBy === null) {
      return false;
    }
    return true;
  };

  // `accessCase` n'est pas doublé, et c'est la garantie plutôt que l'oubli : une
  // clôture ne décide pas d'une arrivée, sans quoi un départ soldé ferait souhaiter
  // la bienvenue à la personne qu'on vient d'offboarder. La barrière lève en nommant
  // le modèle le jour où une lecture s'y risquerait.
  const { doublerBase } = await import("@/test/doubles/db");
  return doublerBase({
    finding: {
      findMany: ({ where }: { where: FiltreConstats }) =>
        Promise.resolve(base.constats.filter((constat) => correspond(constat, where))),
      updateMany: ({ where }: { where: { id: { in: string[] } } }) => {
        for (const constat of base.constats) {
          if (where.id.in.includes(constat.id)) {
            constat.closedBy = null;
          }
        }
        return Promise.resolve({ count: where.id.in.length });
      },
      upsert: ({
        where,
        create,
      }: {
        where: { dedupKey: string };
        create: { kind: string; severity: string; openedAt: Date };
      }) => {
        const existant = base.constats.find((constat) => constat.dedupKey === where.dedupKey);
        if (existant) {
          existant.kind = create.kind;
          existant.openedAt = create.openedAt;
          existant.closedAt = null;
          existant.closeReason = null;
          return Promise.resolve(existant);
        }
        const constat: ConstatEnBase = {
          id: `f-${base.constats.length + 1}`,
          kind: create.kind,
          dedupKey: where.dedupKey,
          openedAt: create.openedAt,
          closedAt: null,
          closeReason: null,
          closedBy: null,
        };
        base.constats.push(constat);
        return Promise.resolve(constat);
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: { closedAt: Date; closeReason: string };
      }) => {
        const constat = base.constats.find((candidat) => candidat.id === where.id);
        if (constat) {
          constat.closedAt = data.closedAt;
          constat.closeReason = data.closeReason;
        }
        return Promise.resolve(constat);
      },
    },
    person: {
      findUnique: ({ where }: { where: { username: string } }) =>
        Promise.resolve({ id: `p-${where.username}` }),
    },
    plan: {
      findMany: ({ where }: { where: { kind: string; state: string } }) =>
        Promise.resolve(
          base.plans
            .filter(
              (plan) =>
                plan.kind === where.kind &&
                plan.state === where.state &&
                plan.caseKind === where.kind,
            )
            .map((plan) => ({
              confirmedAt: plan.confirmedAt,
              steps: plan.steps,
              accessCaseId: dossierDe(plan),
              accessCase: { person: { username: plan.username } },
            })),
        ),
    },
    // Aucun système de ces scénarios ne relève d'accès : un compte vivant y est présent.
    externalIdentity: { findMany: () => Promise.resolve([]) },
    planStep: {
      findMany: ({
        where,
      }: {
        where: {
          state: string;
          executedAt?: { not: null };
          plan?: { confirmedAt: { not: null }; accessCase: { kind: string } };
          validation: { notIn: string[] };
          // Honorée par ce double et non ignorée : la production l'envoie pour écarter ce
          // qu'aucun relevé ne rendra, et un double qui la laisserait passer rendrait
          // l'assertion vraie par construction.
          engagementKey: null;
          capability: { in: string[] };
        };
      }) =>
        Promise.resolve(
          base.etapes
            .filter(
              (etape) =>
                etape.state === where.state &&
                (!where.executedAt || etape.executedAt !== null) &&
                (!where.plan ||
                  (etape.confirmedAt !== undefined &&
                    etape.ancrage !== "geste" &&
                    etape.caseKind === where.plan.accessCase.kind)) &&
                !where.validation.notIn.includes(etape.validation) &&
                (where.engagementKey !== null || etape.engagementKey === undefined) &&
                where.capability.in.includes(capaciteDe(etape)),
            )
            .map((etape) => {
              const fiche = base.fiches.find((candidate) => candidate.username === etape.username);
              // La relation est requise en base des deux côtés : rendre nul ici doublerait une
              // situation que le schéma interdit, et le scénario qui l'aurait oubliée
              // passerait sans qu'on sache pourquoi son étape n'est jamais entrée.
              if (!fiche) {
                throw new Error(`ce harnais n'a pas de fiche pour ${etape.username}`);
              }
              const personne = {
                username: fiche.username,
                returnedAt: fiche.returnedAt,
                identities: identitesDe(fiche).map(({ provider, externalId: compte }) => ({
                  provider,
                  externalId: compte,
                  vanishedAt: null,
                  grants: (fiche.acces ?? [])
                    .filter(
                      (acces) =>
                        acces.provider === provider &&
                        (acces.compte ?? COMPTE_PAR_DEFAUT) === compte,
                    )
                    .map(({ ressource: externalId, role, url = null }) => ({
                      vanishedAt: null,
                      role,
                      resource: { externalId, label: `${externalId}, osc-fr1`, url },
                    })),
                })),
              };
              return {
                label: etape.label,
                systemKey: etape.systemKey,
                capability: capaciteDe(etape),
                action: etape.action ?? "",
                params: etape.params ?? {},
                executedAt: etape.executedAt,
                plan:
                  etape.ancrage === "geste"
                    ? { accessCaseId: null, confirmedAt: null, accessCase: null, subject: personne }
                    : {
                        accessCaseId: etape.dossier ?? dossierDe(etape),
                        confirmedAt: etape.confirmedAt ?? null,
                        accessCase: {
                          kind: etape.caseKind,
                          state: etape.caseState,
                          person: personne,
                        },
                        subject: null,
                      },
              };
            }),
        ),
    },
    resource: {
      findMany: () =>
        Promise.resolve(
          base.fiches.flatMap(({ acces = [] }) =>
            acces.map(({ provider, ressource: externalId, url = null }) => ({
              provider,
              externalId,
              label: `${externalId}, osc-fr1`,
              url,
            })),
          ),
        ),
    },
    syncRun: {
      findFirst: ({ where }: { where: { provider: string; itemsSeen: { gt: number } } }) => {
        const candidats = base.runs
          .filter((run) => run.provider === where.provider && run.itemsSeen > where.itemsSeen.gt)
          .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
        return Promise.resolve(candidats[0] ?? null);
      },
      findMany: () => Promise.resolve(base.relectures),
    },
    auditEvent: {
      create: ({ data }: { data: { action: string; targetId: string | null } }) => {
        base.journal.push({ action: data.action, targetId: data.targetId });
        return Promise.resolve(data);
      },
    },
  });
});

const TERMINALES = ["abandon", "transfere"];

const STARTUPS: IncubatorStartup[] = [
  { ghid: "produit-alpha", name: "Alpha", currentPhase: "acceleration", phaseStart: null },
  { ghid: "produit-omega", name: "Omega", currentPhase: "abandon", phaseStart: null },
];

/** Quinze jours avant la mise en service : c'est la constante qui fait l'amorçage. */
const PREMIERE_COLLECTE = new Date("2026-08-10T02:00:00Z");
const APRES_AMORCAGE = new Date("2026-08-26T02:00:00Z");
const AUJOURDHUI = new Date("2026-08-28T02:00:00Z");

const PART = 0.2;

const personne = (over: Partial<PersonneAvantArrivee> = {}): PersonneAvantArrivee => ({
  username: "camille.rivet",
  fullname: "Camille Rivet",
  attachment: "STARTUPS",
  startups: ["produit-alpha"],
  rattachementsManuels: [],
  missionEnd: new Date("2027-06-30T00:00:00Z"),
  vanishedAt: null,
  firstSeenAt: PREMIERE_COLLECTE,
  returnedAt: null,
  source: "BETA",
  ...over,
});

const lancer = (
  personnes: readonly PersonneAvantArrivee[],
  perimetreComplet: boolean,
  now: Date = AUJOURDHUI,
  derogations: readonly Derogation[] = [],
) =>
  syncConstats(personnes, STARTUPS, [], TERMINALES, now, "correlation-1", {
    perimetreComplet,
    maxNewPersonShare: PART,
    derogations,
  });

const toleree = (cible: Derogation["cible"]): Derogation => ({
  id: "der-1",
  cible,
  raison: "compte de démonstration conservé le temps de la campagne",
  responsable: "operatrice.exemple",
  provenance: "base",
  poseeLe: new Date("2026-08-01T00:00:00Z"),
  echeance: new Date("2026-12-31T00:00:00Z"),
  leveeLe: null,
});

/** Le périmètre relu à chaque passage sur les fiches en base, jamais recopié à côté. */
const perimetre = (): PersonneAvantArrivee[] =>
  base.fiches.map((fiche) =>
    personne({
      username: fiche.username,
      firstSeenAt: fiche.firstSeenAt,
      returnedAt: fiche.returnedAt,
    }),
  );

const cle = (dedupKey: string) => base.constats.find((constat) => constat.dedupKey === dedupKey);

beforeEach(() => {
  base.constats.length = 0;
  base.plans.length = 0;
  base.fiches.length = 0;
  base.etapes.length = 0;
  base.relectures.length = 0;
  base.runs.length = 0;
  base.journal.length = 0;
  base.runs.push({
    provider: FOURNISSEUR_PERIMETRE,
    capability: "list",
    startedAt: PREMIERE_COLLECTE,
    itemsSeen: 12,
  });
});

describe("la levée des arrivées, première des trois portes", () => {
  it("lève l'arrivée que personne n'a accueillie, et se tait dès que le périmètre est tronqué", async () => {
    // Ce que valent les dates de ce fichier tient à leur position autour de la mise en
    // service : la première collecte lui est antérieure, l'arrivée postérieure.
    expect(PREMIERE_COLLECTE < MISE_EN_SERVICE_DES_ARRIVEES).toBe(true);
    expect(APRES_AMORCAGE > MISE_EN_SERVICE_DES_ARRIVEES).toBe(true);

    const arrivante = personne({ firstSeenAt: APRES_AMORCAGE });
    const ancienne = personne({ username: "alex.dupuis", fullname: "Alex Dupuis" });

    const complet = await lancer([arrivante, ancienne], true);

    expect(complet.arrivees).toEqual({ conclu: true, levees: 1 });
    expect(complet.ouverts).toBe(1);
    expect(cle("SCOPE_ENTRY:camille.rivet")).toMatchObject({ kind: "SCOPE_ENTRY", closedAt: null });
    expect(base.journal).toContainEqual({
      action: "finding.open",
      targetId: "SCOPE_ENTRY:camille.rivet",
    });

    // Même situation, périmètre partiel : les fiches qui manquent à une réponse
    // amputée sont exactement celles qu'on prendrait pour des arrivées.
    base.constats.length = 0;
    base.journal.length = 0;
    const partiel = await lancer([arrivante, ancienne], false);

    expect(partiel.arrivees).toEqual({
      conclu: false,
      cause: "perimetre-incomplet",
      message: "périmètre incomplet, aucune arrivée conclue",
    });
    expect(partiel.ouverts).toBe(0);
    expect(base.constats).toEqual([]);

    // Une instance qui n'a encore vu personne n'a pas de borne : une première vue n'y
    // dit pas qu'on vient d'arriver, elle dit que l'outil vient d'ouvrir les yeux.
    base.runs.length = 0;
    const sansAmorcage = await lancer([arrivante, ancienne], true);

    expect(sansAmorcage.arrivees).toMatchObject({ conclu: false, cause: "amorcage-inconnu" });
    expect(base.constats).toEqual([]);
  });
});

describe("la fermeture des constats ouverts, deuxième des trois portes", () => {
  it("ne referme aucune arrivée quand elle n'a pas conclu, et referme le reste", async () => {
    // Camille a été accueillie depuis : son arrivée ne se constate plus. Alex n'est
    // plus sur une startup terminée : son constat de startups ne se vérifie plus non
    // plus. Les deux sont ouverts en base.
    base.constats.push(
      {
        id: "f-1",
        kind: "SCOPE_ENTRY",
        dedupKey: "SCOPE_ENTRY:camille.rivet",
        openedAt: APRES_AMORCAGE,
        closedAt: null,
        closeReason: null,
        closedBy: null,
      },
      {
        id: "f-2",
        kind: "INACTIVE_STARTUP",
        dedupKey: "INACTIVE_STARTUP:alex.dupuis",
        openedAt: APRES_AMORCAGE,
        closedAt: null,
        closeReason: null,
        closedBy: null,
      },
    );
    base.plans.push({
      kind: "ONBOARDING",
      state: "EXECUTED",
      caseKind: "ONBOARDING",
      username: "camille.rivet",
      confirmedAt: APRES_AMORCAGE,
      steps: [{ executedAt: new Date("2026-08-27T09:00:00Z") }],
    });

    const personnes = [
      personne({ firstSeenAt: APRES_AMORCAGE }),
      personne({ username: "alex.dupuis", fullname: "Alex Dupuis" }),
    ];

    const partiel = await lancer(personnes, false);

    // Le constat d'arrivée n'est pas calculé, donc il ne se vérifie plus par
    // construction : le fermer serait effacer un écart qu'on n'a pas regardé.
    expect(cle("SCOPE_ENTRY:camille.rivet")?.closedAt).toBeNull();
    // Et rien d'autre n'est éteint au passage : le reste se réconcilie comme d'habitude.
    expect(cle("INACTIVE_STARTUP:alex.dupuis")?.closedAt).toEqual(AUJOURDHUI);
    expect(partiel.fermes).toBe(1);

    const complet = await lancer(personnes, true);

    expect(complet.fermes).toBe(1);
    expect(cle("SCOPE_ENTRY:camille.rivet")).toMatchObject({
      closedAt: AUJOURDHUI,
      closeReason: "ne se vérifie plus à la collecte",
      closedBy: null,
    });
  });
});

describe("le réarmement des clôtures manuelles, troisième des trois portes", () => {
  it("ne lève aucun verrou d'arrivée quand elle n'a pas conclu, et lève les autres", async () => {
    base.constats.push(
      {
        id: "f-1",
        kind: "SCOPE_ENTRY",
        dedupKey: "SCOPE_ENTRY:camille.rivet",
        openedAt: APRES_AMORCAGE,
        closedAt: APRES_AMORCAGE,
        closeReason: "accès posés à la main avant l'outil",
        closedBy: "operateur.exemple",
      },
      {
        id: "f-2",
        kind: "INACTIVE_STARTUP",
        dedupKey: "INACTIVE_STARTUP:alex.dupuis",
        openedAt: APRES_AMORCAGE,
        closedAt: APRES_AMORCAGE,
        closeReason: "traité",
        closedBy: "operateur.exemple",
      },
    );
    // Les deux situations ont cessé : Camille a été accueillie, Alex a changé de
    // startup. Les deux verrous devraient donc se lever, si on a le droit de conclure.
    base.plans.push({
      kind: "ONBOARDING",
      state: "EXECUTED",
      caseKind: "ONBOARDING",
      username: "camille.rivet",
      confirmedAt: APRES_AMORCAGE,
      steps: [{ executedAt: new Date("2026-08-27T09:00:00Z") }],
    });

    const personnes = [
      personne({ firstSeenAt: APRES_AMORCAGE }),
      personne({ username: "alex.dupuis", fullname: "Alex Dupuis" }),
    ];

    await lancer(personnes, false);

    // Le jugement d'un opérateur ne se défait pas sur une collecte qui n'a rien
    // regardé : le verrou tient tant qu'on ne sait pas si la situation a cessé.
    expect(cle("SCOPE_ENTRY:camille.rivet")?.closedBy).toBe("operateur.exemple");
    expect(cle("INACTIVE_STARTUP:alex.dupuis")?.closedBy).toBeNull();

    await lancer(personnes, true);

    expect(cle("SCOPE_ENTRY:camille.rivet")).toMatchObject({
      closedBy: null,
      closedAt: APRES_AMORCAGE,
    });
  });
});

describe("la vague d'arrivées", () => {
  it("refuse d'en conclure quoi que ce soit, le dit avec ses nombres, et rend leurs constats aux personnes", async () => {
    // Trente arrivées d'un coup sur un périmètre de quatre-vingt-quinze : au-delà de la
    // part, la source ne se distingue plus d'une arrivée collective.
    const anciennes = Array.from({ length: 65 }, (_, rang) =>
      personne({ username: `ancien.${rang}`, fullname: `Ancien ${rang}` }),
    );
    const arrivantes = Array.from({ length: 30 }, (_, rang) =>
      personne({
        username: `arrivant.${rang}`,
        fullname: `Arrivant ${rang}`,
        firstSeenAt: APRES_AMORCAGE,
        // La dernière est aussi sur une startup abandonnée : sans elle, on ne verrait
        // pas que le refus rend son constat de startups à la personne.
        startups: rang === 29 ? ["produit-omega"] : ["produit-alpha"],
      }),
    );

    const resultat = await lancer([...anciennes, ...arrivantes], true);

    expect(resultat.arrivees).toEqual({
      conclu: false,
      cause: "vague",
      message: "vague d'arrivées : 30 pour un périmètre de 95, aucune arrivée conclue",
    });
    expect(base.constats.filter((constat) => constat.kind === "SCOPE_ENTRY")).toEqual([]);
    // La priorité par `continue` avait substitué l'arrivée au constat de startups : le
    // refus repasse par un calcul sans règle, sinon ce constat disparaîtrait avec elle.
    expect(cle("INACTIVE_STARTUP:arrivant.29")).toMatchObject({ kind: "INACTIVE_STARTUP" });
  });
});

describe("les deux dates qui décident d'une arrivée", () => {
  it("tient un onboarding pour fait quand il suit la date de référence, et pour périmé quand il la précède", async () => {
    // Alex est arrivé après l'amorçage et son plan d'arrivée a été exécuté : rien à
    // signaler.
    const accueilDAlex: PlanEnBase = {
      kind: "ONBOARDING",
      state: "EXECUTED",
      caseKind: "ONBOARDING",
      username: "alex.dupuis",
      confirmedAt: APRES_AMORCAGE,
      steps: [{ executedAt: new Date("2026-08-27T09:00:00Z") }],
    };
    base.plans.push(accueilDAlex);

    // Son onboarding d'il y a deux semaines appartient au séjour d'avant.
    base.plans.push({
      kind: "ONBOARDING",
      state: "EXECUTED",
      caseKind: "ONBOARDING",
      username: "camille.rivet",
      confirmedAt: new Date("2026-08-12T09:00:00Z"),
      steps: [{ executedAt: new Date("2026-08-12T10:00:00Z") }],
    });

    const alex = personne({
      username: "alex.dupuis",
      fullname: "Alex Dupuis",
      firstSeenAt: APRES_AMORCAGE,
    });

    const soldee = await lancer([personne(), alex], true);

    expect(soldee.arrivees).toEqual({ conclu: true, levees: 0 });
    expect(cle("SCOPE_ENTRY:camille.rivet")).toBeUndefined();
    expect(cle("SCOPE_ENTRY:alex.dupuis")).toBeUndefined();

    // Elle finit par quitter le référentiel, et la collecte l'y revoit : sa première
    // vue ne bouge pas, mais ce retour daté rouvre un séjour, et son accueil d'il y a
    // deux semaines ne vaut pas pour celui-là.
    const resultat = await lancer([personne({ returnedAt: APRES_AMORCAGE }), alex], true);

    expect(resultat.arrivees).toEqual({ conclu: true, levees: 1 });
    expect(cle("SCOPE_ENTRY:camille.rivet")).toBeDefined();
    expect(cle("SCOPE_ENTRY:alex.dupuis")).toBeUndefined();

    // Un plan à moitié exécuté ne vaut pas accueil : il laisse la personne sans une
    // partie de ses accès.
    base.constats.length = 0;
    accueilDAlex.state = "PARTIALLY_EXECUTED";
    const partiellement = await lancer(
      [personne({ username: "alex.dupuis", fullname: "Alex Dupuis", firstSeenAt: APRES_AMORCAGE })],
      true,
    );

    expect(partiellement.arrivees).toEqual({ conclu: true, levees: 1 });
    expect(cle("SCOPE_ENTRY:alex.dupuis")).toBeDefined();
  });
});

describe("le verrou d'une clôture manuelle tient d'une collecte à l'autre", () => {
  it("laisse l'arrivée close tant qu'elle n'est pas traitée, sans jamais la rouvrir", async () => {
    // Un opérateur a jugé la situation : les accès de Camille avaient été posés à la
    // main avant l'outil, et il n'y a pas de dossier d'arrivée à ouvrir pour autant.
    base.constats.push({
      id: "f-1",
      kind: "SCOPE_ENTRY",
      dedupKey: "SCOPE_ENTRY:camille.rivet",
      openedAt: APRES_AMORCAGE,
      closedAt: APRES_AMORCAGE,
      closeReason: "accès posés à la main avant l'outil",
      closedBy: "operateur.exemple",
    });

    // Rien n'a bougé de son côté : aucun plan d'arrivée n'a été exécuté, et la
    // situation qu'elle a jugée dure encore.
    const personnes = [personne({ firstSeenAt: APRES_AMORCAGE })];

    const premier = await lancer(personnes, true);

    // Le passage a bel et bien conclu et levé le constat dans son calcul : c'est
    // justement parce qu'il le retrouve que le verrou tient, au lieu de sauter.
    expect(premier.arrivees).toEqual({ conclu: true, levees: 1 });
    expect(premier.ouverts).toBe(0);
    expect(premier.fermes).toBe(0);
    expect(cle("SCOPE_ENTRY:camille.rivet")).toMatchObject({
      closedAt: APRES_AMORCAGE,
      closeReason: "accès posés à la main avant l'outil",
      closedBy: "operateur.exemple",
    });
    expect(base.journal).not.toContainEqual({
      action: "finding.open",
      targetId: "SCOPE_ENTRY:camille.rivet",
    });

    // La nuit suivante ne change rien. Rouvrir chaque nuit un constat qu'un opérateur
    // a clos reviendrait à lui resservir un travail qu'il a déjà fait, et c'est ainsi
    // qu'une file cesse d'être lue.
    const second = await lancer(personnes, true);

    expect(second.ouverts).toBe(0);
    expect(base.constats).toHaveLength(1);
    expect(cle("SCOPE_ENTRY:camille.rivet")?.closedBy).toBe("operateur.exemple");
    expect(base.journal.filter((ligne) => ligne.targetId?.startsWith("SCOPE_ENTRY"))).toEqual([]);
  });
});

describe("une dérogation fait cesser le signalement, pas la situation", () => {
  it("tait l'écart qu'elle couvre, laisse remonter les autres, et ne touche à aucun verrou", async () => {
    // Given deux personnes arrivées sans que personne ne les accueille, dont une seule
    // est tolérée,
    const arrivantes = [
      personne({ firstSeenAt: APRES_AMORCAGE }),
      personne({
        username: "alex.dupuis",
        fullname: "Alex Dupuis",
        firstSeenAt: APRES_AMORCAGE,
      }),
    ];

    // When la collecte passe avec cette tolérance,
    const passage = await lancer(arrivantes, true, AUJOURDHUI, [
      toleree({ type: "personne", username: "camille.rivet" }),
    ]);

    // Then l'écart toléré ne s'ouvre pas et ne laisse aucune trace d'ouverture, tandis
    // que l'autre remonte comme si de rien n'était : c'est toute la valve,
    expect(passage.ouverts).toBe(1);
    expect(passage.couverts).toBe(1);
    expect(cle("SCOPE_ENTRY:camille.rivet")).toBeUndefined();
    expect(cle("SCOPE_ENTRY:alex.dupuis")).toMatchObject({ kind: "SCOPE_ENTRY", closedAt: null });
    expect(base.journal).not.toContainEqual({
      action: "finding.open",
      targetId: "SCOPE_ENTRY:camille.rivet",
    });

    // Then le compte rendu distingue ce qui se tait de ce qui est actif, sans quoi la
    // tolérance rendrait la file plus courte sans que personne ne sache pourquoi.
    expect(passage.actifs).toBe(1);
  });

  it("laisse intact le verrou qu'un opérateur avait posé sur la situation qu'elle couvre", async () => {
    // Given un constat qu'un opérateur avait clos lui-même, sur la personne qu'une
    // tolérance vient couvrir,
    base.constats.push({
      id: "f-1",
      kind: "SCOPE_ENTRY",
      dedupKey: "SCOPE_ENTRY:camille.rivet",
      openedAt: APRES_AMORCAGE,
      closedAt: APRES_AMORCAGE,
      closeReason: "accès posés à la main avant l'outil",
      closedBy: "operateur.exemple",
    });
    const arrivantes = [personne({ firstSeenAt: APRES_AMORCAGE })];

    // When la collecte passe avec la tolérance,
    await lancer(arrivantes, true, AUJOURDHUI, [
      toleree({ type: "personne", username: "camille.rivet" }),
    ]);

    // Then le verrou tient, et c'est la garantie que rien ne montrerait : le
    // réarmement se juge sur tout ce que la collecte a constaté et non sur ce qu'elle
    // a retenu, sans quoi une tolérance effacerait la marque d'une clôture décidée par
    // quelqu'un, en silence.
    expect(cle("SCOPE_ENTRY:camille.rivet")).toMatchObject({
      closedBy: "operateur.exemple",
      closeReason: "accès posés à la main avant l'outil",
    });
  });
});

const CLE_DEMENTI = "OVERDUE_MANUAL_ACTION:github:camille.rivet";

const RETRAIT_DAOUT = new Date("2026-08-27T09:00:00Z");
const RETOUR = new Date("2027-02-15T02:00:00Z");
const NUIT_DU_RETOUR = new Date("2027-02-20T02:00:00Z");
const NUIT_DE_LA_CLOTURE = new Date("2027-02-21T02:00:00Z");
const NUIT_SUIVANTE = new Date("2027-02-22T02:00:00Z");
const RETRAIT_DE_MARS = new Date("2027-03-10T09:00:00Z");
const NUIT_DE_MARS = new Date("2027-03-11T02:00:00Z");
const SECOND_RETOUR = new Date("2027-09-01T02:00:00Z");
const NUIT_DE_SEPTEMBRE = new Date("2027-09-05T02:00:00Z");

const relire = (startedAt: Date) => {
  base.relectures.length = 0;
  base.relectures.push({ provider: "github", startedAt });
};

const ouverturesDuDementi = () =>
  base.journal.filter((ligne) => ligne.targetId === CLE_DEMENTI && ligne.action === "finding.open");

describe("un geste sur un objet possédé n'est pas une coupure", () => {
  it("ne se fait pas démentir par le compte, que transférer un dépôt ne retire pas", async () => {
    // Given un départ dont le transfert d'un dépôt est pointé fait, et le compte de la
    // personne toujours observé au matin
    base.fiches.push({
      username: "camille.rivet",
      firstSeenAt: PREMIERE_COLLECTE,
      returnedAt: null,
      comptes: ["github"],
    });
    const transfert: EtapeEnBase = {
      label: "Transférer le dépôt incubateur-ademe/annuaire",
      systemKey: "github",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: RETRAIT_DAOUT,
      caseKind: "OFFBOARDING",
      caseState: "CONFIRMED",
      username: "camille.rivet",
      capability: "reference",
    };
    base.etapes.push(transfert);
    relire(new Date("2026-08-28T01:00:00Z"));

    // When la collecte tourne
    await lancer(perimetre(), true);

    // Then rien ne se lève : le compte encore là ne dit rien d'un dépôt transféré
    expect(cle(CLE_DEMENTI)).toBeUndefined();

    // Then une étape neutre ne se fait pas démentir non plus
    transfert.capability = "neutral";
    await lancer(perimetre(), true);
    expect(cle(CLE_DEMENTI)).toBeUndefined();

    // Then la même étape, si elle était une coupure, se ferait démentir
    delete transfert.capability;
    await lancer(perimetre(), true);
    expect(cle(CLE_DEMENTI)).toMatchObject({ kind: "OVERDUE_MANUAL_ACTION" });
  });
});

describe("une étape se confronte dans son sens, quel que soit le dossier qui la porte", () => {
  it("dément une sortie déclarée dans une arrivée, même une fois cette arrivée exécutée", async () => {
    // Given une arrivée exécutée dont une étape retirait un accès, et le compte toujours là
    base.fiches.push({
      username: "camille.rivet",
      firstSeenAt: PREMIERE_COLLECTE,
      returnedAt: null,
      comptes: ["github"],
    });
    base.etapes.push({
      label: "Retirer camille.rivet de son ancienne équipe",
      systemKey: "github",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: RETRAIT_DAOUT,
      caseKind: "ONBOARDING",
      caseState: "CONFIRMED",
      username: "camille.rivet",
      capability: "revoke",
    });
    base.plans.push({
      kind: "ONBOARDING",
      state: "EXECUTED",
      caseKind: "ONBOARDING",
      username: "camille.rivet",
      confirmedAt: RETRAIT_DAOUT,
      steps: [{ executedAt: new Date(RETRAIT_DAOUT.getTime() + 3_600_000) }],
    });
    relire(new Date("2026-08-28T01:00:00Z"));

    // When la collecte tourne
    await lancer(perimetre(), true);

    // Then le compte encore là dément la sortie, que sa propre arrivée ne défait pas
    expect(cle(CLE_DEMENTI)).toMatchObject({ kind: "OVERDUE_MANUAL_ACTION", closedAt: null });

    // When le compte disparaît, then le constat se referme
    base.fiches[0]?.comptes.pop();
    await lancer(perimetre(), true);
    expect(cle(CLE_DEMENTI)).toMatchObject({ closedAt: AUJOURDHUI });
  });
});

describe("un retrait qui nomme sa ressource se confronte à elle seule", () => {
  it("dément par l'accès visé, et se tait sur ce que le compte garde ailleurs", async () => {
    // Given deux applications, et le retrait d'une seule déclaré fait
    const quittee = { provider: "scalingo", ressource: "app-1", role: "owner" };
    const gardee = { provider: "scalingo", ressource: "app-2", role: "owner" };
    const acces: NonNullable<FicheEnBase["acces"]> = [quittee, gardee];
    base.fiches.push({
      username: "camille.rivet",
      firstSeenAt: PREMIERE_COLLECTE,
      returnedAt: null,
      comptes: ["scalingo"],
      acces,
    });
    base.etapes.push({
      label: "Retirer camille.rivet de friches",
      systemKey: "scalingo",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: RETRAIT_DAOUT,
      caseKind: "CUSTOM",
      caseState: "CONFIRMED",
      username: "camille.rivet",
      capability: "revoke",
      params: {
        application: "friches",
        ...accesRetireEcrit({
          ressource: "app-1",
          compte: COMPTE_PAR_DEFAUT,
          role: "owner",
          gardes: ["viewer"],
        }),
      },
    });
    base.relectures = [{ provider: "scalingo", startedAt: new Date("2026-08-28T01:00:00Z") }];
    const dementis = () =>
      base.constats.filter(({ kind, closedAt }) => kind === "OVERDUE_MANUAL_ACTION" && !closedAt);

    // When la collecte revoit l'application quittée, then le retrait est démenti
    await lancer(perimetre(), true);
    expect(dementis()).toHaveLength(1);

    // When l'application transférée le compte encore comme collaborateur, then le constat reste
    acces[0] = { ...quittee, role: "collaborator" };
    await lancer(perimetre(), true);
    expect(dementis()).toHaveLength(1);

    // When il ne lui reste sur elle qu'un rôle gardé au moment du retrait, et que son second
    // compte y tient encore le rôle retiré au premier, then le constat se referme
    acces[0] = { ...quittee, role: "viewer" };
    acces.push({ ...quittee, compte: "compte-2" });
    await lancer(perimetre(), true);
    expect(dementis()).toEqual([]);

    // When le premier compte y retrouve le rôle retiré, then le constat se rouvre
    acces[0] = quittee;
    await lancer(perimetre(), true);
    expect(dementis()).toHaveLength(1);
  });

  it("cesse d'être démenti quand un modèle rouvre le même accès, et lui seul", async () => {
    // Given un retrait d'une application déclaré fait, et l'accès de nouveau observé
    base.fiches.push({
      username: "camille.rivet",
      firstSeenAt: PREMIERE_COLLECTE,
      returnedAt: null,
      comptes: ["scalingo"],
      acces: [{ provider: "scalingo", ressource: "friches", role: "collaborator" }],
    });
    const retrait: EtapeEnBase = {
      label: "Retirer camille.rivet de friches",
      systemKey: "scalingo",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: RETRAIT_DAOUT,
      caseKind: "CUSTOM",
      caseState: "CONFIRMED",
      username: "camille.rivet",
      capability: "revoke",
      params: {
        application: "friches",
        ...accesRetireEcrit({
          ressource: "friches",
          compte: COMPTE_PAR_DEFAUT,
          role: "collaborator",
          gardes: [],
        }),
      },
    };
    base.etapes.push(retrait);
    base.relectures = [{ provider: "scalingo", startedAt: new Date("2026-08-28T01:00:00Z") }];
    const dementis = () =>
      base.constats.filter(({ kind, closedAt }) => kind === "OVERDUE_MANUAL_ACTION" && !closedAt);
    const rouvrir = (application: string, quand: number): EtapeEnBase => ({
      ...retrait,
      label: `Inviter camille.rivet sur ${application}`,
      dossier: `reprise-${application}-${quand}`,
      executedAt: new Date(RETRAIT_DAOUT.getTime() + quand),
      capability: "grant",
      action: "inviter-comme-collaborateur",
      params: { application, region: "osc-fr1", role: "collaborator" },
    });

    // When un autre modèle ouvre une autre application après, ou la même avant, then le
    // démenti tient
    base.etapes.push(rouvrir("annuaire", 3_600_000), rouvrir("friches", -3_600_000));
    await lancer(perimetre(), true);
    expect(dementis()).toHaveLength(1);

    // When un modèle trouve l'accès déjà en place, then seul un plan confirmé après le retrait
    // referme le démenti
    const trouver = (application: string, quand: number): EtapeEnBase => ({
      ...rouvrir(application, quand),
      state: "ALREADY_PRESENT",
      executedAt: null,
      confirmedAt: new Date(RETRAIT_DAOUT.getTime() + quand),
    });
    base.etapes.push(trouver("annuaire", 3_600_000), trouver("friches", -3_600_000));
    await lancer(perimetre(), true);
    expect(dementis()).toHaveLength(1);
    const dejaEnPlace = trouver("friches", 3_600_000);
    base.etapes.push(dejaEnPlace);
    await lancer(perimetre(), true);
    expect(dementis()).toEqual([]);
    base.etapes.splice(base.etapes.indexOf(dejaEnPlace), 1);
    await lancer(perimetre(), true);
    expect(dementis()).toHaveLength(1);

    // When un autre modèle rouvre la même application après, then il se referme
    base.etapes.push(rouvrir("friches", 3_600_000));
    await lancer(perimetre(), true);
    expect(dementis()).toEqual([]);

    // Given le même enchaînement sur une équipe, relevée sous son numéro et rouverte par son nom
    const equipe = "https://github.com/orgs/incubateur-ademe/teams/coeur";
    base.fiches[0]?.comptes.push("github");
    base.fiches[0]?.acces?.push({
      provider: "github",
      ressource: "incubateur-ademe#77",
      role: "member",
      url: equipe,
    });
    base.relectures.push({ provider: "github", startedAt: new Date("2026-08-28T01:00:00Z") });
    base.etapes.push({
      ...retrait,
      systemKey: "github",
      dossier: "sortie-equipe",
      params: accesRetireEcrit({
        ressource: "incubateur-ademe#77",
        compte: COMPTE_PAR_DEFAUT,
        role: "member",
        gardes: [],
      }),
    });
    const rejoindre = (slug: string): EtapeEnBase => ({
      ...rouvrir(slug, 3_600_000),
      systemKey: "github",
      action: "ajouter-a-l-equipe",
      params: { organisation: "incubateur-ademe", equipe: slug, role: "member" },
    });

    // Then rejoindre une autre équipe ne le referme pas, rejoindre celle-là si
    base.etapes.push(rejoindre("design"));
    await lancer(perimetre(), true);
    expect(dementis()).toHaveLength(1);
    base.etapes.push(rejoindre("coeur"));
    await lancer(perimetre(), true);
    expect(dementis()).toEqual([]);

    // Given l'organisation entière quittée avant ces équipes, et retrouvée en les rejoignant
    base.fiches[0]?.acces?.push({
      provider: "github",
      ressource: "incubateur-ademe",
      role: "member",
    });
    const quitter = (ressource: string): EtapeEnBase => ({
      ...retrait,
      systemKey: "github",
      dossier: `sortie-${ressource}`,
      params: accesRetireEcrit({
        ressource,
        compte: COMPTE_PAR_DEFAUT,
        role: "member",
        gardes: [],
      }),
    });

    // Then rejoindre une équipe referme aussi le retrait de son organisation
    base.etapes.push(quitter("incubateur-ademe"));
    await lancer(perimetre(), true);
    expect(dementis()).toEqual([]);

    // When c'est un administrateur qu'on y retrouve, then la place d'équipe ne l'explique pas,
    // qu'elle ait été donnée ou trouvée déjà en place
    const organisation = base.fiches[0]?.acces?.find(
      ({ ressource }) => ressource === "incubateur-ademe",
    );
    if (!organisation) throw new Error("L'accès à l'organisation manque au scénario.");
    organisation.role = "admin";
    await lancer(perimetre(), true);
    expect(dementis()).toHaveLength(1);
    base.etapes.push({
      ...rejoindre("coeur"),
      state: "ALREADY_PRESENT",
      executedAt: null,
      confirmedAt: new Date(RETRAIT_DAOUT.getTime() + 7_200_000),
    });
    await lancer(perimetre(), true);
    expect(dementis()).toHaveLength(1);

    // When il redevient simple membre, then le démenti se referme
    organisation.role = "member";
    await lancer(perimetre(), true);
    expect(dementis()).toEqual([]);
  });
  it("tient le démenti d'un départ pour l'application qu'il coupe, réouverture ailleurs comprise", async () => {
    // Given un départ qui coupe deux applications, dont une seule est encore observée
    const restant = { provider: "scalingo", ressource: "friches", role: "limited" };
    base.fiches.push({
      username: "camille.rivet",
      firstSeenAt: PREMIERE_COLLECTE,
      returnedAt: null,
      comptes: ["scalingo"],
      acces: [restant],
    });
    // L'autre application reste connue de la collecte par un collègue qui la tient encore
    base.fiches.push({
      username: "ines.carmin",
      firstSeenAt: PREMIERE_COLLECTE,
      returnedAt: null,
      comptes: ["scalingo"],
      acces: [{ ...restant, ressource: "annuaire" }],
    });
    const couper = (application: string): EtapeEnBase => ({
      label: `Retirer camille.rivet de ${application}`,
      systemKey: "scalingo",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: RETRAIT_DAOUT,
      caseKind: "OFFBOARDING",
      caseState: "CONFIRMED",
      username: "camille.rivet",
      action: "retirer-des-collaborateurs",
      params: { application, region: "osc-fr1" },
    });
    const rouvrir = (application: string): EtapeEnBase => ({
      ...couper(application),
      label: `Inviter camille.rivet sur ${application}`,
      caseKind: "CUSTOM",
      dossier: `reprise-${application}`,
      executedAt: new Date(RETRAIT_DAOUT.getTime() + 3_600_000),
      capability: "grant",
      action: "inviter-comme-collaborateur",
      params: { application, region: "osc-fr1", role: "collaborator" },
    });
    base.etapes.push(couper("friches"), couper("annuaire"));
    base.relectures = [{ provider: "scalingo", startedAt: new Date("2026-08-28T01:00:00Z") }];
    const dementis = () =>
      base.constats
        .filter(({ kind, closedAt }) => kind === "OVERDUE_MANUAL_ACTION" && !closedAt)
        .map(({ dedupKey }) => dedupKey);

    // When la collecte relit, then seul le retrait de l'application encore tenue est démenti
    await lancer(perimetre(), true);
    const [dementi, ...autres] = dementis();
    expect(dementi).toBeDefined();
    expect(autres).toEqual([]);

    // When un modèle rouvre l'autre application, then le démenti tient
    base.etapes.push(rouvrir("annuaire"));
    await lancer(perimetre(), true);
    expect(dementis()).toEqual([dementi]);

    // When un modèle rouvre celle-ci, then il se referme
    base.etapes.push(rouvrir("friches"));
    await lancer(perimetre(), true);
    expect(dementis()).toEqual([]);
  });
});

describe("une action déclarée faite cesse d'être démentie par le retour de la personne", () => {
  it("suit le dossier et non la personne, sur la séquence partir, revenir, repartir", async () => {
    // Given un départ en cours, son étape GitHub pointée hier, et le compte toujours
    // observé au matin
    base.fiches.push({
      username: "camille.rivet",
      firstSeenAt: PREMIERE_COLLECTE,
      returnedAt: null,
      comptes: ["github"],
    });
    const departDAout: EtapeEnBase = {
      label: "Retirer camille.rivet de l'organisation incubateur-ademe",
      systemKey: "github",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: RETRAIT_DAOUT,
      caseKind: "OFFBOARDING",
      caseState: "CONFIRMED",
      username: "camille.rivet",
    };
    base.etapes.push(departDAout);
    relire(new Date("2026-08-28T01:00:00Z"));

    // When la collecte tourne
    await lancer(perimetre(), true);

    // Then la parole est démentie, et le journal en porte la trace
    expect(cle(CLE_DEMENTI)).toMatchObject({ kind: "OVERDUE_MANUAL_ACTION", closedAt: null });
    expect(ouverturesDuDementi()).toHaveLength(1);

    // When la collecte la revoit après l'avoir perdue de vue, le départ étant toujours
    // en cours : une nuit sautée à l'espace-membre suffit à dater un retour.
    const fiche = base.fiches[0];
    if (!fiche) {
      throw new Error("la fiche vient d'être posée");
    }
    fiche.returnedAt = RETOUR;
    relire(new Date("2027-02-19T01:00:00Z"));

    await lancer(perimetre(), true, NUIT_DU_RETOUR);

    // Then le démenti tient : tant que ce départ est le dossier en cours, ce qu'il
    // demande reste attendu, et une date que personne n'a décidée ne l'efface pas.
    expect(cle(CLE_DEMENTI)?.closedAt).toBeNull();
    expect(ouverturesDuDementi()).toHaveLength(1);

    // When le départ est enfin soldé, et son compte rouvert à bon droit dans le cadre
    // de son accueil
    departDAout.caseState = "DONE";

    await lancer(perimetre(), true, NUIT_DE_LA_CLOTURE);

    // Then le retrait d'août appartient au séjour d'avant : il a bien eu lieu, et le
    // constat se ferme tout seul. Ce qui reste, c'est le retour lui-même, qui est une
    // arrivée à traiter.
    expect(cle(CLE_DEMENTI)).toMatchObject({
      closedAt: NUIT_DE_LA_CLOTURE,
      closeReason: "ne se vérifie plus à la collecte",
    });
    expect(cle("SCOPE_ENTRY:camille.rivet")).toMatchObject({ closedAt: null });

    // And rien ne le rouvre à la collecte suivante : sans borne, le démenti suivrait la
    // personne d'un séjour au suivant.
    await lancer(perimetre(), true, NUIT_SUIVANTE);

    expect(cle(CLE_DEMENTI)?.closedAt).toEqual(NUIT_DE_LA_CLOTURE);
    expect(ouverturesDuDementi()).toHaveLength(1);

    // When elle repart, l'étape du nouveau départ est pointée, et le compte est encore là
    const departDeMars: EtapeEnBase = {
      label: "Retirer camille.rivet de l'organisation incubateur-ademe",
      systemKey: "github",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: RETRAIT_DE_MARS,
      caseKind: "OFFBOARDING",
      caseState: "CONFIRMED",
      username: "camille.rivet",
    };
    base.etapes.push(departDeMars);
    relire(new Date("2027-03-11T01:00:00Z"));

    await lancer(perimetre(), true, NUIT_DE_MARS);

    // Then le constat rouvre sous la même clé, avec une date d'ouverture neuve : la
    // forme de la clé ne bouge pas, les verrous de clôture manuelle s'appuient dessus.
    expect(cle(CLE_DEMENTI)).toMatchObject({
      dedupKey: CLE_DEMENTI,
      closedAt: null,
      openedAt: NUIT_DE_MARS,
    });
    expect(ouverturesDuDementi()).toHaveLength(2);

    // When un opérateur le clôt à la main, puis ce départ est soldé et la personne
    // revient encore une fois
    const dementi = cle(CLE_DEMENTI);
    if (!dementi) {
      throw new Error("le constat vient d'être rouvert");
    }
    dementi.closedAt = NUIT_DE_MARS;
    dementi.closedBy = "operateur.exemple";
    departDeMars.caseState = "DONE";
    fiche.returnedAt = SECOND_RETOUR;
    relire(new Date("2027-09-04T01:00:00Z"));

    await lancer(perimetre(), true, NUIT_DE_SEPTEMBRE);

    // Then sa clôture tient : le verrou se réarme pour qu'un épisode ultérieur puisse
    // être signalé, mais rien ne rouvre ce qu'il a jugé.
    expect(cle(CLE_DEMENTI)).toMatchObject({ closedAt: NUIT_DE_MARS, closedBy: null });
    expect(ouverturesDuDementi()).toHaveLength(2);
  });

  it("ne se tait pas sur une fiche plus jeune que le dossier qu'elle porte", async () => {
    // Given un départ soldé en janvier sur une fiche fabriquée pour nommer un compte
    // GitHub isolé, son étape pointée, et le compte toujours observé
    base.etapes.push({
      label: "Retirer github-jdoe de l'organisation incubateur-ademe",
      systemKey: "github",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: new Date("2027-01-10T09:00:00Z"),
      caseKind: "OFFBOARDING",
      caseState: "DONE",
      username: "jean.doe",
    });
    relire(new Date("2027-06-10T01:00:00Z"));

    // When l'espace-membre finit par créer sa vraie fiche, et la fusion y déplace ce
    // départ : la fiche qui le porte est désormais plus jeune que lui
    base.fiches.push({
      username: "jean.doe",
      firstSeenAt: new Date("2027-06-01T02:00:00Z"),
      returnedAt: null,
      comptes: ["github"],
    });

    await lancer(perimetre(), true, new Date("2027-06-11T02:00:00Z"));

    // Then la parole reste opposable : une première vue dit quand une fiche a été
    // créée, jamais qu'un séjour a recommencé, et la fusion réécrit justement la clé
    // pour que ce compte continue d'être constaté.
    expect(cle("OVERDUE_MANUAL_ACTION:github:jean.doe")).toMatchObject({
      kind: "OVERDUE_MANUAL_ACTION",
      closedAt: null,
    });
  });

  it("ne dément pas une arrivée soldée par le départ qui la défait", async () => {
    // Given une invitation GitHub pointée le 20 août, sur un dossier d'arrivée que
    // personne n'a clos, et aucun compte observé depuis
    base.fiches.push({
      username: "alex.dupuis",
      firstSeenAt: PREMIERE_COLLECTE,
      returnedAt: null,
      comptes: [],
    });
    base.etapes.push({
      label: "Inviter alex.dupuis dans l'organisation incubateur-ademe",
      systemKey: "github",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: new Date("2026-08-20T09:00:00Z"),
      caseKind: "ONBOARDING",
      caseState: "CONFIRMED",
      username: "alex.dupuis",
    });
    relire(new Date("2026-08-28T01:00:00Z"));

    // When aucun départ n'a encore été exécuté
    await lancer(perimetre(), true);

    // Then l'absence de compte dément bien la parole : l'invitation n'a pas pris
    expect(cle("OVERDUE_MANUAL_ACTION:github:alex.dupuis")).toMatchObject({ closedAt: null });

    // When le départ du 25 août est exécuté, et c'est lui qui a fait disparaître le compte
    base.plans.push({
      kind: "OFFBOARDING",
      state: "EXECUTED",
      caseKind: "OFFBOARDING",
      username: "alex.dupuis",
      confirmedAt: new Date("2026-08-24T09:00:00Z"),
      steps: [{ executedAt: new Date("2026-08-25T09:00:00Z") }],
    });

    await lancer(perimetre(), true);

    // Then l'invitation cesse d'être opposable, dossier d'arrivée vivant ou non : ce
    // qu'elle avait donné a été défait à bon droit, et l'accuser de n'avoir pas pris
    // serait le contraire de la vérité.
    expect(cle("OVERDUE_MANUAL_ACTION:github:alex.dupuis")).toMatchObject({
      closedAt: AUJOURDHUI,
      closeReason: "ne se vérifie plus à la collecte",
    });
  });
});

describe("un octroi hors dossier se confronte à la collecte, comme celui d'une arrivée", () => {
  const CLE_HORS_DOSSIER = "OVERDUE_MANUAL_ACTION:scalingo:nour.exemple";

  it("dément ce que la collecte contredit, et se tait sur ce qu'aucun relevé ne rend", async () => {
    // Given une personne pour qui un geste hors dossier a déclaré une invitation faite
    // hier, et aucun compte observé sur ce système
    base.fiches.push({
      username: "nour.exemple",
      firstSeenAt: PREMIERE_COLLECTE,
      returnedAt: null,
      comptes: [],
    });
    base.etapes.push({
      label: "Inviter nour.exemple dans mon-application comme limited",
      systemKey: "scalingo",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: new Date("2026-08-27T09:00:00Z"),
      // Un plan de geste ne porte pas de dossier : ces deux valeurs ne sont jamais lues.
      caseKind: "MANUAL_OP",
      caseState: "CONFIRMED",
      username: "nour.exemple",
      ancrage: "geste",
    });
    base.relectures.push({ provider: "scalingo", startedAt: new Date("2026-08-28T01:00:00Z") });

    // When la collecte tourne
    await lancer(perimetre(), true);

    // Then le démenti se lève, alors qu'aucun dossier ne porte cette étape : un octroi
    // hors dossier ouvre un accès comme celui d'une arrivée, et le laisser dehors lui
    // retirait le seul contrôle qu'une lecture puisse porter
    expect(cle(CLE_HORS_DOSSIER)).toMatchObject({
      kind: "OVERDUE_MANUAL_ACTION",
      closedAt: null,
    });
    expect(base.journal).toContainEqual({
      action: "finding.open",
      targetId: CLE_HORS_DOSSIER,
    });

    // When le compte se met à paraître au relevé suivant
    const fiche = base.fiches[0];
    if (!fiche) {
      throw new Error("la fiche vient d'être posée");
    }
    fiche.comptes.push("scalingo");

    await lancer(perimetre(), true);

    // Then le démenti se ferme tout seul, comme celui d'un dossier
    expect(cle(CLE_HORS_DOSSIER)).toMatchObject({
      closedAt: AUJOURDHUI,
      closeReason: "ne se vérifie plus à la collecte",
    });
  });

  it("ne dément jamais une étape qui porte une clé d'engagement", async () => {
    // Given un jeton émis par un geste hors dossier, dont l'étape porte une clé
    // d'engagement, et aucun compte observé sur ce système
    base.fiches.push({
      username: "nour.exemple",
      firstSeenAt: PREMIERE_COLLECTE,
      returnedAt: null,
      comptes: [],
    });
    base.etapes.push({
      label: "Émettre un jeton restreint pour nour.exemple : inventaire d'une région",
      systemKey: "scalingo",
      state: "SUCCEEDED",
      validation: "NONE",
      executedAt: new Date("2026-08-27T09:00:00Z"),
      caseKind: "MANUAL_OP",
      caseState: "CONFIRMED",
      username: "nour.exemple",
      ancrage: "geste",
      engagementKey: "scalingo:jeton:inventaire-d-une-region:osc-fr1:nour.exemple",
    });
    base.relectures.push({ provider: "scalingo", startedAt: new Date("2026-08-28T01:00:00Z") });

    // When la collecte tourne
    await lancer(perimetre(), true);

    // Then rien ne se lève : une clé d'engagement dit que ce que l'étape ouvre ne
    // reparaîtra dans aucun relevé, et l'absence observée en est la définition
    expect(cle(CLE_HORS_DOSSIER)).toBeUndefined();
    expect(base.journal).toEqual([]);

    // Then la même étape sans clé se ferait démentir, elle : c'est bien la clé qui décide
    const etape = base.etapes[0];
    if (!etape) {
      throw new Error("l'étape vient d'être posée");
    }
    delete etape.engagementKey;

    await lancer(perimetre(), true);

    expect(cle(CLE_HORS_DOSSIER)).toMatchObject({ kind: "OVERDUE_MANUAL_ACTION" });
  });
});
