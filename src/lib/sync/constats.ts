import { CONNECTEURS } from "@/connectors";
import { accesRetireLu } from "@/core/acces-retire";
import {
  arriveeMassive,
  chuteExcessive,
  FOURNISSEUR_PERIMETRE,
  REFUS_DE_VAGUE,
} from "@/core/collecte";
import { designe, type RessourceNommee } from "@/core/connector";
import {
  type AccesAccorde,
  type ActionDeclaree,
  amorcageDesArrivees,
  type Constat,
  constatsDAccesEchus,
  constatsDActionsDeclarees,
  constatsDe,
  constatsDIdentites,
  type IdentiteConstatable,
  MISE_EN_SERVICE_DES_ARRIVEES,
  type PersonneConstatable,
  type RegleArrivee,
  typesReconcilies,
  verrousDeCloture,
} from "@/core/constat";
import { couvertureDesConstats, type Derogation, RAISON_COUVERT } from "@/core/derogation";
import { dossierVivant, type SensDossier, sensOppose } from "@/core/dossier";
import { ancrageLu } from "@/core/geste";
import { autoriseUneRevocation } from "@/core/rapprochement";
import { sensDUneEtape } from "@/core/sens-etape";
import type { FindingKind } from "@/generated/prisma/enums";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import type { IncubatorStartup } from "@/lib/espace-membre";

/**
 * Ce que la collecte sait d'une personne avant que la base n'y pose la date dont
 * dépend une arrivée. Elle se lit ici, à côté de la règle qui la compare, plutôt
 * qu'au milieu de la projection du périmètre : c'est une date de dossier, pas un fait
 * observé sur la personne.
 */
export type PersonneAvantArrivee = Omit<PersonneConstatable, "arriveeTraiteeLe">;

/**
 * Ce que le passage a fait des arrivées : un compte, ou une raison de n'avoir rien
 * conclu. Ce n'est pas un confort de compte rendu : le refus de vague ne bascule pas
 * le statut du run, contrairement à la chute du périmètre, si bien que cette phrase
 * est sa seule trace.
 */
export type ArriveesDuPassage =
  | { conclu: true; levees: number }
  | { conclu: false; cause: "perimetre-incomplet" | "amorcage-inconnu" | "vague"; message: string };

export interface ConstatsResult {
  ouverts: number;
  fermes: number;
  /** Ce qu'une dérogation a tu : compté à part des actifs, sans quoi il disparaîtrait. */
  couverts: number;
  actifs: number;
  arrivees: ArriveesDuPassage;
}

export interface StartupsResult {
  revues: number;
  disparues: number;
  /** Vrai quand la chute observée a interdit de conclure à des sorties. */
  chuteRefusee: boolean;
}

/**
 * Le référentiel local des startups, qui sert à juger si une personne travaille
 * encore sur quelque chose de vivant.
 *
 * Une startup retirée de l'incubateur n'était jusqu'ici jamais datée : sa dernière
 * phase connue restait vraie pour toujours, et les constats de phase continuaient de
 * s'appuyer dessus. `vanishedAt` dit maintenant qu'on ne l'observe plus, ce qui n'est
 * pas la même chose que de la déclarer terminée.
 */
export async function syncStartups(
  startups: readonly IncubatorStartup[],
  incubatorGhid: string,
  now: Date,
  options: { daterDisparitions: boolean; maxScopeDrop: number },
): Promise<StartupsResult> {
  for (const startup of startups) {
    const data = {
      name: startup.name,
      incubatorGhid,
      currentPhase: startup.currentPhase,
      phaseStart: startup.phaseStart ? new Date(`${startup.phaseStart}T00:00:00Z`) : null,
      lastSeenAt: now,
      vanishedAt: null,
    };
    await prisma.startup.upsert({
      where: { ghid: startup.ghid },
      update: data,
      create: { ...data, ghid: startup.ghid, firstSeenAt: now },
    });
  }

  if (!options.daterDisparitions) {
    return { revues: startups.length, disparues: 0, chuteRefusee: false };
  }

  // Même garde que sur les identités, et pour la même raison : une clause
  // d'exclusion portant sur une liste vide n'exclut personne, et sortirait d'un coup
  // toutes les startups de l'incubateur.
  const reference = await prisma.startup.count({ where: { incubatorGhid, vanishedAt: null } });
  if (chuteExcessive(reference, startups.length, options.maxScopeDrop)) {
    return { revues: startups.length, disparues: 0, chuteRefusee: true };
  }

  const vues = startups.map((startup) => startup.ghid);
  const parties = await prisma.startup.updateMany({
    where: { incubatorGhid, ghid: { notIn: vues }, vanishedAt: null },
    data: { vanishedAt: now },
  });

  return { revues: startups.length, disparues: parties.count, chuteRefusee: false };
}

/**
 * Les constats sont réconciliés à chaque collecte : ceux qui ne se vérifient plus se
 * ferment tout seuls. Un constat qu'il faut clore à la main pour une situation déjà
 * résolue devient du bruit, et le bruit fait ignorer le reste.
 */
export async function syncConstats(
  personnes: readonly PersonneAvantArrivee[],
  startups: readonly IncubatorStartup[],
  identites: readonly IdentiteConstatable[],
  phasesTerminales: readonly string[],
  now: Date,
  correlationId: string,
  options: {
    perimetreComplet: boolean;
    maxNewPersonShare: number;
    /**
     * Reçues plutôt que lues ici : l'instant auquel elles se jugent n'appartient pas à
     * ce passage, un plan confirmé les rejouant à l'instant de sa confirmation.
     */
    derogations: readonly Derogation[];
  },
): Promise<ConstatsResult> {
  const phaseParStartup = new Map(startups.map((s) => [s.ghid, s.currentPhase]));

  // Les deux sens se lisent d'un coup : l'arrivée décide du constat d'arrivée, et
  // chacun borne les déclarations de l'autre, un départ exécuté défaisant à bon droit
  // ce qu'une arrivée avait donné et réciproquement.
  const [arrivees, departs] = await Promise.all([
    plansExecutes("ONBOARDING"),
    plansExecutes("OFFBOARDING"),
  ]);
  const executions: ExecutionsParSens = {
    ONBOARDING: arrivees,
    OFFBOARDING: departs,
  };
  const observees: PersonneConstatable[] = personnes.map((personne) => ({
    ...personne,
    arriveeTraiteeLe: derniereExecution(executions.ONBOARDING.get(personne.username)),
  }));

  // Un périmètre tronqué ne conclut rien sur les arrivées : les fiches qui manquent à
  // une réponse amputée sont exactement celles qu'on prendrait pour des arrivées.
  const amorcage = options.perimetreComplet ? await dateDAmorcage() : null;
  const regleCandidate: RegleArrivee | null = amorcage === null ? null : { amorcage };

  // Les arrivées se comptent sur un calcul complet et non sur un décompte écrit ici :
  // la règle qui juge une arrivée vit dans le noyau, et la recopier pour compter la
  // ferait diverger.
  const calcul = constatsDe(observees, phaseParStartup, phasesTerminales, now, regleCandidate);
  const levees = calcul.filter((constat) => constat.kind === "SCOPE_ENTRY").length;

  const perimetreConnu = observees.filter(
    (personne) => personne.vanishedAt === null && personne.source !== "SERVICE",
  ).length;

  // La part se mesure sur le périmètre d'avant, celui que les arrivées viennent élargir,
  // et non sur celui d'après qui les contient déjà : mesurée sur le second, la même vague
  // paraîtrait toujours plus modeste qu'elle ne l'est, et d'autant plus qu'elle est
  // grosse. C'est aussi ce qui rend le garde-fou symétrique de celui des chutes, qui
  // compare lui aussi ce qu'on observe à ce qu'on connaissait avant le passage.
  const vague = arriveeMassive(perimetreConnu - levees, levees, options.maxNewPersonShare);

  // La liste des types réconciliables décide des trois portes de ce passage, et une
  // seule fonction la rend : la levée juste en dessous, la fermeture des constats
  // ouverts, le réarmement des clôtures manuelles. « Ne pas conclure » n'est jamais
  // « produire une liste vide » : une porte qui jugerait à côté refermerait un constat
  // à tort ou lèverait un verrou qu'un opérateur a posé, et les deux pannes sont
  // muettes.
  const reconcilies = typesReconcilies({
    arriveesConcluantes: regleCandidate !== null && !vague,
  });

  // La règle du calcul retenu se lit sur cette liste : ce que la réconciliation ne
  // tient pas pour réconciliable ne se lève pas non plus. Le résultat ne s'élague pas
  // pour autant, la priorité par `continue` ayant substitué l'arrivée à d'autres
  // constats : la retirer demande un second calcul sans règle, sans quoi un
  // `INACTIVE_STARTUP` que l'arrivée masquait disparaîtrait avec elle.
  const regleRetenue = reconcilies.includes("SCOPE_ENTRY") ? regleCandidate : null;

  const constats = [
    ...(regleRetenue === regleCandidate
      ? calcul
      : constatsDe(observees, phaseParStartup, phasesTerminales, now, regleRetenue)),
    ...constatsDIdentites(identites),
    ...constatsDActionsDeclarees(await actionsDeclarees(executions)),
    ...constatsDAccesEchus(await accesAccordes(), now),
  ];
  // Le partage vient après le second calcul sans règle d'arrivée, et avant tout le
  // reste : ce qui est couvert ne s'ouvre pas, et se ferme en le disant.
  const { retenus, couverts } = couvertureDesConstats(constats, options.derogations);
  const cleCouverte = new Set(couverts.map(({ constat }) => constat.dedupKey));
  const parCle = new Map<string, Constat>(retenus.map((c) => [c.dedupKey, c]));

  const existants = await prisma.finding.findMany({
    where: { closedAt: null, kind: { in: reconcilies } },
    select: { id: true, dedupKey: true },
  });
  const clesExistantes = new Set(existants.map((f) => f.dedupKey));

  // Un opérateur a jugé ces situations traitées. Les rouvrir chaque nuit tant
  // qu'elles durent reviendrait à lui resservir un travail qu'il a déjà fait, et
  // c'est ainsi qu'une file cesse d'être lue.
  const clos = await prisma.finding.findMany({
    where: {
      closedBy: { not: null },
      closedAt: { not: null },
      kind: { in: reconcilies },
    },
    select: { id: true, dedupKey: true },
  });

  // Sur la liste entière et non sur les retenus : une dérogation fait cesser le
  // signalement, pas la situation. Nourri par les seuls retenus, ce calcul verserait
  // dans `aRearmer` des constats qu'un opérateur a jugés traités, et leur retirerait
  // la marque de sa clôture sans que rien ne le dise.
  const { verrouilles, aRearmer } = verrousDeCloture(
    clos,
    new Set(constats.map((c) => c.dedupKey)),
  );

  if (aRearmer.length > 0) {
    await prisma.finding.updateMany({
      where: { id: { in: aRearmer.map((f) => f.id) } },
      data: { closedBy: null },
    });
  }

  let ouverts = 0;
  for (const constat of retenus) {
    if (clesExistantes.has(constat.dedupKey) || verrouilles.has(constat.dedupKey)) {
      continue;
    }
    const personne = constat.username
      ? await prisma.person.findUnique({
          where: { username: constat.username },
          select: { id: true },
        })
      : null;
    // Une situation qui s'était résolue peut se reproduire : quelqu'un revient dans
    // le périmètre puis en ressort, une startup quitte une phase terminale puis y
    // retombe. La clé de déduplication reste la même, et elle est unique sur toute la
    // table, pas seulement sur les constats ouverts. Créer sans plus de précaution
    // ferait échouer la collecte entière au moment précis où elle a quelque chose à
    // signaler. Le constat est donc rouvert, sa date d'ouverture disant depuis quand
    // dure l'épisode en cours ; les précédents restent dans le journal.
    await prisma.finding.upsert({
      where: { dedupKey: constat.dedupKey },
      update: {
        kind: constat.kind as FindingKind,
        severity: constat.severity,
        personId: personne?.id ?? null,
        externalIdentityId: constat.identiteId ?? null,
        openedAt: now,
        closedAt: null,
        closeReason: null,
      },
      create: {
        kind: constat.kind as FindingKind,
        dedupKey: constat.dedupKey,
        severity: constat.severity,
        personId: personne?.id ?? null,
        externalIdentityId: constat.identiteId ?? null,
        openedAt: now,
      },
    });
    ouverts += 1;
    audit({
      actorKind: "SYSTEM",
      action: "finding.open",
      targetType: "finding",
      targetId: constat.dedupKey,
      correlationId,
      after: { detail: constat.detail },
      result: "SUCCESS",
    });
  }

  const aFermer = existants.filter((f) => !parCle.has(f.dedupKey));
  for (const finding of aFermer) {
    await prisma.finding.update({
      where: { id: finding.id },
      data: {
        closedAt: now,
        closeReason: cleCouverte.has(finding.dedupKey)
          ? RAISON_COUVERT
          : "ne se vérifie plus à la collecte",
      },
    });
    audit({
      actorKind: "SYSTEM",
      action: "finding.close",
      targetType: "finding",
      targetId: finding.dedupKey,
      correlationId,
      result: "SUCCESS",
    });
  }

  return {
    ouverts,
    fermes: aFermer.length,
    couverts: couverts.length,
    actifs: retenus.length,
    arrivees: compteRenduDesArrivees({
      perimetreComplet: options.perimetreComplet,
      amorcage,
      vague,
      levees,
      perimetreConnu,
    }),
  };
}

function compteRenduDesArrivees({
  perimetreComplet,
  amorcage,
  vague,
  levees,
  perimetreConnu,
}: {
  perimetreComplet: boolean;
  amorcage: Date | null;
  vague: boolean;
  levees: number;
  perimetreConnu: number;
}): ArriveesDuPassage {
  if (!perimetreComplet) {
    return {
      conclu: false,
      cause: "perimetre-incomplet",
      message: "périmètre incomplet, aucune arrivée conclue",
    };
  }
  if (amorcage === null) {
    return {
      conclu: false,
      cause: "amorcage-inconnu",
      message: "aucune collecte n'a encore vu le périmètre, aucune arrivée conclue",
    };
  }
  if (vague) {
    return {
      conclu: false,
      cause: "vague",
      message:
        `${REFUS_DE_VAGUE} : ${levees} pour un périmètre de ${perimetreConnu}, ` +
        "aucune arrivée conclue",
    };
  }
  return { conclu: true, levees };
}

/**
 * La borne à partir de laquelle une entrée dans le périmètre est une vraie arrivée.
 *
 * `itemsSeen > 0` plutôt qu'un statut : un run qui n'a vu personne n'a ouvert les yeux
 * sur aucun périmètre, et un run partiel qui a vu du monde a bel et bien créé des
 * fiches dont la première vue ne doit pas passer pour une arrivée.
 *
 * Le premier passage ne lève rien de lui-même, et ce n'est pas un hasard : la collecte
 * du périmètre pose le même instant sur la trace du run et sur le `firstSeenAt` des
 * fiches qu'elle crée, or l'égalité est exclue de l'éligibilité. Sur cette instance
 * c'est de toute façon la constante qui fait la borne, la première collecte lui étant
 * antérieure d'une semaine.
 */
export async function dateDAmorcage(): Promise<Date | null> {
  const premiere = await prisma.syncRun.findFirst({
    where: { provider: FOURNISSEUR_PERIMETRE, capability: "list", itemsSeen: { gt: 0 } },
    orderBy: { startedAt: "asc" },
    select: { startedAt: true },
  });

  return amorcageDesArrivees(premiere?.startedAt ?? null, MISE_EN_SERVICE_DES_ARRIVEES);
}

interface Execution {
  dossierId: string | null;
  executeLe: Date;
}

type ExecutionsParSens = Readonly<Record<SensDossier, ReadonlyMap<string, readonly Execution[]>>>;

/**
 * Quand les mouvements de ce sens ont été exécutés pour chacun, pour ceux dont ils
 * l'ont été.
 *
 * Une seule requête pour tout le périmètre : interroger par personne ferait cent
 * allers-retours pour une règle qui tient en une comparaison de dates. `EXECUTED` et
 * lui seul, un plan à moitié exécuté laissant la personne sans une partie de ses
 * accès ; le sens se lit sur le dossier comme ailleurs, et le plan doit porter le même
 * sens que lui, non une réparation de dérive posée sous le même dossier.
 *
 * La date de chaque exécution est celle du dernier pointage et non celle de la confirmation :
 * c'est le pointage qui a fait passer le plan en `EXECUTED`, la confirmation ne dit
 * que le moment où il a été approuvé. Un plan sans étape datée retombe sur elle.
 */
async function plansExecutes(sens: SensDossier): Promise<Map<string, Execution[]>> {
  const plans = await prisma.plan.findMany({
    where: { kind: sens, state: "EXECUTED", accessCase: { kind: sens } },
    select: {
      confirmedAt: true,
      steps: { select: { executedAt: true } },
      accessCaseId: true,
      accessCase: { select: { person: { select: { username: true } } } },
    },
  });

  const executions = new Map<string, Execution[]>();

  for (const plan of plans) {
    const username = plan.accessCase?.person.username;
    if (!username) {
      continue;
    }

    let executeLe = plan.confirmedAt;
    for (const etape of plan.steps) {
      if (etape.executedAt && (executeLe === null || etape.executedAt > executeLe)) {
        executeLe = etape.executedAt;
      }
    }

    if (executeLe !== null) {
      const siennes = executions.get(username) ?? [];
      siennes.push({ dossierId: plan.accessCaseId, executeLe });
      executions.set(username, siennes);
    }
  }

  return executions;
}

/**
 * `horsDossier` écarte celui d'où vient l'étape qu'on confronte. Un plan peut retirer un
 * accès pendant une arrivée, et l'exécution de cette arrivée ne défait pas ce retrait.
 */
function derniereExecution(
  executions: readonly Execution[] | undefined,
  horsDossier: string | null = null,
): Date | null {
  let derniere: Date | null = null;
  for (const { dossierId, executeLe } of executions ?? []) {
    if (horsDossier !== null && dossierId === horsDossier) {
      continue;
    }
    if (derniere === null || derniere < executeLe) {
      derniere = executeLe;
    }
  }
  return derniere;
}

/**
 * Ce qu'on a déclaré avoir fait, confronté à ce qu'on observe.
 *
 * Une étape pointée « faite » n'est qu'une parole tant qu'une lecture du système ne
 * l'a pas confirmée. On rapproche donc chaque déclaration de trois choses : le sens
 * du geste, l'existence du compte de la personne sur ce système, et la date de la
 * dernière relecture.
 *
 * Les deux ancrages, dossier et geste hors dossier. Un octroi déclaré hors dossier ouvre
 * un accès comme celui d'une arrivée, et le laisser dehors lui retirait le seul contrôle
 * qu'une lecture puisse porter, celui que le second regard ne remplace pas.
 */
async function actionsDeclarees(executions: ExecutionsParSens): Promise<ActionDeclaree[]> {
  const personneConstatable = {
    select: {
      username: true,
      returnedAt: true,
      identities: {
        select: {
          provider: true,
          externalId: true,
          vanishedAt: true,
          grants: {
            select: {
              vanishedAt: true,
              role: true,
              resource: { select: { externalId: true, label: true, url: true } },
            },
          },
        },
      },
    },
  } as const;

  const etapeConstatable = {
    label: true,
    systemKey: true,
    capability: true,
    action: true,
    params: true,
    executedAt: true,
    plan: {
      select: {
        accessCaseId: true,
        confirmedAt: true,
        accessCase: {
          select: {
            kind: true,
            state: true,
            person: personneConstatable,
          },
        },
        subject: personneConstatable,
      },
    },
  } as const;

  const etapes = await prisma.planStep.findMany({
    // Les deux dimensions, exactement la règle d'`estSoldee` : une étape déclarée
    // faite dont personne n'a encore contrôlé la preuve n'est qu'une parole en
    // suspens, et la confronter à ce qu'on observe fermerait un constat sur elle. Un
    // refus rend d'ailleurs l'étape à `PENDING`, si bien que seul `AWAITING` se
    // rencontre ici : le dire des deux valeurs garde cette lecture alignée sur
    // `estSoldee` le jour où l'une d'elles change de sens.
    //
    // Et jamais une étape qui porte une clé d'engagement. Elle en porte une si et seulement
    // si ce qu'elle ouvre ne reparaîtra dans aucun relevé du connecteur qui l'a émise : la
    // confronter à la collecte démentirait chaque émission réussie, l'absence observée
    // étant sa définition et non son échec.
    //
    // Ni un geste sur un objet possédé : transférer un dépôt ne retire pas le compte de qui
    // part, et le revoir encore là ne dément rien. Ni une étape neutre, dont aucun compte ne
    // dit si elle a été faite.
    where: {
      state: "SUCCEEDED",
      executedAt: { not: null },
      validation: { notIn: ["AWAITING", "REFUSED"] },
      engagementKey: null,
      capability: { in: ["grant", "revoke"] },
    },
    select: etapeConstatable,
  });

  // Un accès trouvé déjà en place n'a rien exécuté, donc rien à démentir : l'étape ne fait que
  // rouvrir ce qu'une autre avait retiré, à la date où son plan l'a voulu.
  const dejaEnPlace = await prisma.planStep.findMany({
    where: {
      state: "ALREADY_PRESENT",
      validation: { notIn: ["AWAITING", "REFUSED"] },
      engagementKey: null,
      capability: { in: ["grant", "revoke"] },
      plan: { confirmedAt: { not: null }, accessCase: { kind: "CUSTOM" } },
    },
    select: etapeConstatable,
  });
  const inversantes = [
    ...etapes,
    ...dejaEnPlace.map((etape) => ({ ...etape, executedAt: etape.plan.confirmedAt })),
  ];

  const relectures = await relecturesParSysteme();
  const relevants = await systemesQuiRelevent();

  // Un modèle libre mêle les sens, son dossier n'en a donc aucun à opposer en bloc : seules
  // ses étapes du système en défont une autre.
  const inverseeParUnModele = (
    { plan, systemKey }: (typeof etapes)[number],
    sens: SensDossier,
    { username, identities }: (typeof etapes)[number]["plan"]["subject"] & {},
    cible: CibleDUnRetrait | null,
  ): Date | null => {
    const encoreTenus = cible
      ? identities
          .filter(({ provider, vanishedAt }) => provider === systemKey && vanishedAt === null)
          .flatMap(({ externalId, grants }) =>
            grants.filter((grant) => grant.vanishedAt === null && dement(cible, externalId, grant)),
          )
      : [];

    return inversantes
      .filter((autre) => {
        const dossier = autre.plan.accessCase;
        if (
          dossier?.kind !== "CUSTOM" ||
          dossier.person.username !== username ||
          autre.systemKey !== systemKey ||
          autre.plan.accessCaseId === plan.accessCaseId ||
          sensDUneEtape(autre.capability) !== sensOppose(sens)
        ) {
          return false;
        }
        const ouvert = cible && accesOuvertPar(autre);
        // Au rôle observé, et non au rôle retiré : une place dans une équipe explique qu'on
        // retrouve un membre de l'organisation, jamais qu'on y retrouve un administrateur.
        return (
          !ouvert ||
          (encoreTenus.length > 0 &&
            encoreTenus.every(({ role, resource }) =>
              [{ ...ouvert.ressource, couverts: ouvert.couverts }, ouvert.parent].some(
                (donne) =>
                  donne !== undefined && designe(donne, resource) && donne.couverts.includes(role),
              ),
            ))
        );
      })
      .reduce<Date | null>((derniere, { executedAt }) => laPlusRecente(derniere, executedAt), null);
  };

  const cibles = new Map(
    etapes.map((etape) => [
      etape,
      sensDUneEtape(etape.capability) === "OFFBOARDING" ? cibleDuRetrait(etape) : null,
    ]),
  );
  const connues = await ressourcesConnues(
    new Set(
      [...cibles].flatMap(([{ systemKey }, cible]) => (cible?.acces === null ? [systemKey] : [])),
    ),
  );

  const declarees: ActionDeclaree[] = [];

  for (const etape of etapes) {
    const ancrage = ancrageLu(etape.plan.accessCase, etape.plan.subject);
    const sens = sensDUneEtape(etape.capability);
    if (!ancrage || !etape.executedAt || sens === null) {
      continue;
    }

    const declareeLe = etape.executedAt;
    const personne = ancrage.sorte === "dossier" ? ancrage.dossier.person : ancrage.sujet;
    const cible = cibles.get(etape) ?? null;
    // Une ressource que plus aucune collecte ne nomme ainsi, une application renommée par
    // exemple : le retrait se juge sur tout le système plutôt que de se croire tenu.
    const jugee =
      cible &&
      (cible.acces !== null ||
        (connues.get(etape.systemKey) ?? []).some((lue) => designe(cible.ressource, lue)))
        ? cible
        : null;

    declarees.push({
      label: etape.label,
      systemKey: etape.systemKey,
      username: personne.username,
      sens,
      declareeLe,
      // Un geste n'a pas de dossier à tenir vivant, et le dire vivant le rendrait
      // opposable par-delà un retour de la personne : un séjour qui recommence ne doit pas
      // se faire démentir par ce qu'un séjour précédent avait ouvert.
      dossierEncoreVivant: ancrage.sorte === "dossier" && dossierVivant(ancrage.dossier.state),
      retourLe: personne.returnedAt,
      inverseeLe: laPlusRecente(
        derniereExecution(
          executions[sensOppose(sens)].get(personne.username),
          etape.plan.accessCaseId,
        ),
        inverseeParUnModele(etape, sens, personne, cible),
      ),
      compteToujoursLa: personne.identities.some(
        (identite) =>
          identite.provider === etape.systemKey &&
          identite.vanishedAt === null &&
          (jugee === null
            ? tientUnAcces(
                identite.provider,
                identite.grants.some(({ vanishedAt }) => vanishedAt === null),
                relevants,
              )
            : identite.grants.some(
                (grant) => grant.vanishedAt === null && dement(jugee, identite.externalId, grant),
              )),
      ),
      relueLe: relectures.get(etape.systemKey) ?? null,
    });
  }

  return declarees;
}

/** La dernière lecture complète de chaque système, celle qui peut démentir ou confirmer. */
async function relecturesParSysteme(): Promise<Map<string, Date>> {
  const relectures = new Map<string, Date>();
  for (const releve of await prisma.syncRun.findMany({
    where: { capability: "list", status: "OK" },
    distinct: ["provider"],
    orderBy: { startedAt: "desc" },
    select: { provider: true, startedAt: true },
  })) {
    relectures.set(releve.provider, releve.startedAt);
  }
  return relectures;
}

/**
 * Les octrois soldés, à comparer à ce que la collecte voit encore.
 *
 * Jamais une étape qui porte une clé d'engagement : ce qu'elle ouvre ne paraît dans aucun
 * relevé, et son terme la reprend de lui-même.
 */
async function accesAccordes(): Promise<AccesAccorde[]> {
  const personneTenante = {
    select: {
      username: true,
      identities: {
        where: { vanishedAt: null },
        select: {
          provider: true,
          matchMethod: true,
          grants: {
            where: { vanishedAt: null },
            select: {
              role: true,
              resource: { select: { externalId: true, label: true, url: true } },
            },
          },
        },
      },
    },
  } as const;

  const etapes = await prisma.planStep.findMany({
    where: {
      capability: "grant",
      state: { in: ["SUCCEEDED", "ALREADY_PRESENT"] },
      validation: { notIn: ["AWAITING", "REFUSED"] },
      engagementKey: null,
    },
    select: {
      id: true,
      label: true,
      systemKey: true,
      action: true,
      params: true,
      riskLevel: true,
      grantExpiresAt: true,
      plan: {
        select: {
          confirmedAt: true,
          createdAt: true,
          accessCase: { select: { person: personneTenante } },
          subject: personneTenante,
        },
      },
    },
  });

  const relectures = await relecturesParSysteme();
  const relevants = await systemesQuiRelevent();
  const octrois = etapes.map((etape) => {
    const parametres = parametresLus(etape.params);
    const octroi = accesOuvertPar(etape);
    return { etape, parametres, octroi };
  });
  const connues = await ressourcesConnues(
    new Set(octrois.flatMap(({ etape, octroi }) => (octroi ? [etape.systemKey] : []))),
  );

  return octrois.flatMap(({ etape, parametres, octroi }): AccesAccorde[] => {
    const personne = etape.plan.accessCase?.person ?? etape.plan.subject;
    if (!personne) {
      return [];
    }

    const role = typeof parametres["role"] === "string" ? parametres["role"] : null;
    // Une ressource que plus aucune collecte ne nomme ainsi, une application renommée par
    // exemple, ne se retrouve plus : l'accès se cherche alors sous ses rôles tenants sur tout
    // le système, plutôt que de refermer le constat sur un accès peut-être toujours tenu.
    const ressource =
      octroi && (connues.get(etape.systemKey) ?? []).some((lue) => designe(octroi.ressource, lue))
        ? octroi.ressource
        : undefined;
    const roles = octroi?.roles ?? (role === null ? null : [role]);
    // Une ressemblance n'ouvre aucune coupure, et ce constat demande d'en faire une : un
    // compte rattaché ainsi ne tient l'accès de personne.
    // Un compte que son système garde après l'avoir retiré, un membre Notion rendu inactif,
    // ne porte plus aucun accès vivant : il ne tient plus rien.
    const comptes = personne.identities.filter(
      ({ provider, matchMethod, grants }) =>
        provider === etape.systemKey &&
        autoriseUneRevocation(matchMethod) &&
        tientUnAcces(provider, grants.length > 0, relevants),
    );
    const vises = comptes
      .flatMap(({ grants }) => grants)
      .filter((grant) => roles === null || roles.includes(grant.role))
      .filter((grant) =>
        ressource === undefined
          ? // Quitter l'équipe laisse la place dans l'organisation, sous le même rôle.
            octroi?.parent === undefined || !designe(octroi.parent, grant.resource)
          : designe(ressource, grant.resource),
      );

    return [
      {
        etapeId: etape.id,
        label: etape.label,
        systemKey: etape.systemKey,
        username: personne.username,
        role,
        ressource: octroi === undefined ? null : JSON.stringify(octroi.ressource),
        tenants: roles ?? [],
        // Une seule horloge pour départager deux décisions, la confirmation : un octroi soldé
        // au précheck ne porte aucune date d'exécution, et comparer celle d'un autre à sa
        // confirmation départagerait deux plans selon l'ordre de leurs lancements.
        accordeLe: etape.plan.confirmedAt ?? etape.plan.createdAt,
        termeLe: etape.grantExpiresAt,
        risque: etape.riskLevel,
        encoreTenu:
          roles === null && ressource === undefined ? comptes.length > 0 : vises.length > 0,
        relueLe: relectures.get(etape.systemKey) ?? null,
      },
    ];
  });
}

async function ressourcesConnues(
  systemes: ReadonlySet<string>,
): Promise<
  ReadonlyMap<string, readonly { externalId: string; label: string; url: string | null }[]>
> {
  if (systemes.size === 0) {
    return new Map();
  }
  // Celles qui portent ou ont porté un accès, et elles seules : un projet Scalingo se libelle
  // comme une application et n'en porte jamais. Une application supprimée garde son nom et ses
  // accès disparus, et le constat s'y referme.
  const lues = await prisma.resource.findMany({
    where: { provider: { in: [...systemes] }, grants: { some: {} } },
    select: { provider: true, externalId: true, label: true, url: true },
  });
  const parSysteme = new Map<string, { externalId: string; label: string; url: string | null }[]>();
  for (const { provider, ...lue } of lues) {
    parSysteme.set(provider, [...(parSysteme.get(provider) ?? []), lue]);
  }
  return parSysteme;
}

/**
 * Les systèmes qui relèvent des accès. Un compte vivant n'y tient quelque chose que par un
 * accès vivant : un compte que son système garde après l'avoir retiré, un membre Notion rendu
 * inactif, n'en porte aucun, qu'il en ait eu ou non. Ailleurs, sa présence suffit.
 */
async function systemesQuiRelevent(): Promise<ReadonlySet<string>> {
  const lus = await prisma.externalIdentity.findMany({
    where: { grants: { some: {} } },
    distinct: ["provider"],
    select: { provider: true },
  });
  return new Set(lus.map(({ provider }) => provider));
}

function parametresLus(params: unknown): Record<string, unknown> {
  return typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
}

function accesOuvertPar(etape: { systemKey: string; action: string; params: unknown }) {
  return CONNECTEURS.find(({ contract }) => contract.key === etape.systemKey)?.accesDeLOctroi?.({
    action: etape.action,
    params: parametresLus(etape.params),
  });
}

function laPlusRecente(une: Date | null, autre: Date | null): Date | null {
  return une === null || (autre !== null && une < autre) ? autre : une;
}

interface CibleDUnRetrait {
  ressource: RessourceNommee;
  /** L'accès précis, quand le retrait n'en vise qu'un. Un départ coupe tous ceux de la ressource. */
  acces: { compte: string; role: string; gardes: readonly string[] } | null;
}

/** La ressource qu'un retrait vise. Nulle, il porte sur tout le système. */
function cibleDuRetrait(etape: {
  systemKey: string;
  action: string;
  params: unknown;
}): CibleDUnRetrait | null {
  const params = parametresLus(etape.params);
  const vise = accesRetireLu(params);
  if (vise) {
    const { ressource, ...acces } = vise;
    return { ressource: { externalId: ressource }, acces };
  }
  const ressource = CONNECTEURS.find(
    ({ contract }) => contract.key === etape.systemKey,
  )?.ressourceDuRetrait?.({ action: etape.action, params });
  return ressource ? { ressource, acces: null } : null;
}

/**
 * Un rôle que le compte ne tenait pas au calcul du retrait est l'accès visé, seulement
 * rétrogradé. Un rôle qu'il tenait déjà a été gardé par choix.
 */
function dementLeRetrait(
  { compte, role: retire, gardes }: NonNullable<CibleDUnRetrait["acces"]>,
  externalId: string,
  role: string,
): boolean {
  return externalId === compte && (role === retire || !gardes.includes(role));
}

function dement(
  { ressource, acces }: CibleDUnRetrait,
  externalId: string,
  {
    role,
    resource,
  }: { role: string; resource: { externalId: string; label: string; url: string | null } },
): boolean {
  return (
    designe(ressource, resource) && (acces === null || dementLeRetrait(acces, externalId, role))
  );
}

function tientUnAcces(
  provider: string,
  aUnAccesVivant: boolean,
  relevants: ReadonlySet<string>,
): boolean {
  return !relevants.has(provider) || aUnAccesVivant;
}
