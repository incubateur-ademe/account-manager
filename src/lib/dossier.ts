import { randomUUID } from "node:crypto";
import { z } from "zod";

import { CONNECTEURS } from "@/connectors";
import {
  type EtapeAAcces,
  lireChoixDAcces,
  profilsDesEtapes,
  profilsRetenus,
} from "@/core/acces-modele";
import type {
  Connector,
  Intent,
  ObservedAccess,
  OpenEngagement,
  PlannedStep,
  RunContext,
} from "@/core/connector";
import {
  type CompteCouvrable,
  systemesEntierementToleres,
  toleranceDuCompteVise,
} from "@/core/derogation";
import {
  ETATS_VIVANTS,
  type EtatEtape,
  type EtatValidation,
  etatApresPointage,
  etatDeNaissance,
  type GenreDossier,
  type SensDossier,
  type SystemesDuDepart,
  systemesDuDepart,
} from "@/core/dossier";
import type { IntentionDUnGeste } from "@/core/geste";
import type { OctroiCalcule, RefusDOctroi } from "@/core/octroi";
import {
  assembler,
  type EtapeAssemblee,
  type EtapeEcartee,
  empreinteDuPlan,
  exigerDesCombinaisonsValides,
} from "@/core/plan";
import { clesDeProfils } from "@/core/profils";
import { adresseProuvee, autoriseUneRevocation } from "@/core/rapprochement";
import { type ReferenceLue, referencesAgissantes } from "@/core/reference";
import { Prisma } from "@/generated/prisma/client";
import { AUCUN_PROFIL, octroisDesProfils, type ProfilsResolus } from "@/lib/arrivee";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { derogationsApplicables } from "@/lib/derogation";
import { env } from "@/lib/env";
import { engagementsOuverts } from "@/lib/geste";
import { etapesDeclarees, type ModeleApplique } from "@/lib/modele-plan";
import { AUCUN_RETRAIT, ouverturesRetirees, retraitsDuModele, vivantOuLu } from "@/lib/retrait";

/**
 * Durée de validité d'un plan. Passé ce délai, ce qui a été constaté est trop vieux
 * pour qu'on agisse dessus sans regarder à nouveau : la personne a pu récupérer un
 * accès, en perdre un autre, ou revenir.
 */
const VALIDITE_JOURS = 7;

const RISQUE = { low: "LOW", medium: "MEDIUM", high: "HIGH" } as const;

/** Ce qu'un plan demande aux connecteurs, dans un sens comme dans l'autre. */
const INTENTION: Record<SensDossier, Intent["kind"]> = {
  ONBOARDING: "grant",
  OFFBOARDING: "revoke",
};

const AUCUN_SYSTEME: ComptesDuDepart = {
  ...{ revocables: [], observes: [], nonConfirmes: [] },
  comptes: [],
  accesParSysteme: new Map(),
  lus: { identites: [], acces: [] },
};

const AUCUN_OCTROI = { etapes: [], refus: [] } as const;

/**
 * Les systèmes sur lesquels la personne a été observée, répartis selon ce qu'on a le
 * droit d'y faire. Planifier ailleurs reviendrait à demander de retirer quelqu'un
 * d'un endroit où il n'est pas : chaque ligne d'un plan doit appeler un geste, sinon
 * c'est une liste qu'on cesse de lire.
 *
 * Une identité disparue ne compte pas : elle dit qu'on ne l'observe plus, donc qu'il
 * n'y a plus rien à couper. Sauf pour un plan confirmé, qui garde ce que son calcul a lu.
 */
interface ComptesDuDepart extends SystemesDuDepart {
  /** Les comptes un par un, que la répartition par système ne porte pas. */
  comptes: readonly CompteCouvrable[];
  /**
   * Les accès sûrs, par système. Un connecteur ne sait pas sur quelles ressources une
   * personne détient un accès, et les relire à chaque calcul de plan coûterait une lecture
   * distante là où le socle les a déjà en base.
   */
  accesParSysteme: ReadonlyMap<string, readonly ObservedAccess[]>;
  /** L'adresse dont le socle répond, pour les systèmes qui visent une adresse et non un compte. */
  adresse?: string;
  lus: LecturesDuPlan;
}

/** Les comptes et les accès qu'un calcul a lus, par identifiant. */
export interface LecturesDuPlan {
  identites: readonly string[];
  acces: readonly string[];
  /**
   * Absente d'un plan confirmé avant que les objets possédés ne se lisent : il n'en a lu
   * aucun, et n'en relit aucun.
   */
  references?: readonly string[];
}

export const lecturesDuPlan = z.object({
  identites: z.array(z.string()),
  acces: z.array(z.string()),
  references: z.array(z.string()).optional(),
});

/** Ce qu'un plan confirmé a lu, relu depuis sa colonne. Illisible ou absent, rien. */
export function lecturesConfirmees(valeur: unknown): LecturesDuPlan | undefined {
  const lues = lecturesDuPlan.safeParse(valeur);
  return lues.success ? lues.data : undefined;
}

const AUCUN_OBJET = { lignes: [], ids: [] } as const;

/**
 * Les objets que possèdent les comptes d'une personne, vivants, et pour un plan confirmé ceux
 * que son calcul avait lus.
 *
 * La vie du compte n'est pas filtrée : un objet survit à son compte. Une ligne ne se réutilise
 * jamais, un changement de compte ou de destin en ouvrant une neuve, si bien que l'identifiant
 * désigne exactement ce qui a été lu.
 */
async function objetsDeLaPersonne(
  personId: string,
  lus: LecturesDuPlan | undefined,
  gele: boolean,
): Promise<{ lignes: readonly ReferenceLue[]; ids: readonly string[] }> {
  // Un plan confirmé avant que les objets possédés ne se lisent n'en relit aucun, y compris
  // celui dont la colonne des lectures est nulle, plus ancienne encore.
  if (gele && lus?.references === undefined) {
    return AUCUN_OBJET;
  }
  const lues = await prisma.reference.findMany({
    where: { externalIdentity: { personId }, ...vivantOuLu(lus?.references) },
    select: {
      id: true,
      provider: true,
      onOffboard: true,
      resource: { select: { externalId: true, label: true, url: true } },
      externalIdentity: { select: { matchMethod: true } },
    },
  });
  return {
    lignes: lues.map((lue) => ({
      provider: lue.provider,
      resourceExternalId: lue.resource.externalId,
      resourceLabel: lue.resource.label,
      url: lue.resource.url,
      onOffboard: lue.onOffboard,
      matchMethod: lue.externalIdentity?.matchMethod ?? "NONE",
    })),
    ids: lues.map(({ id }) => id),
  };
}

/**
 * Les comptes d'une personne, et pour un plan confirmé ceux que son calcul avait lus.
 *
 * Un plan confirmé se recalcule au démarrage de l'exécution, et son empreinte doit rester
 * celle qu'on a approuvée. Lu au présent seul, un accès retiré à la main entre-temps ferait
 * disparaître ou changer l'étape qui le visait, et le plan entier serait refusé, alors que
 * le précheck sait solder un accès déjà absent. Un compte apparu depuis entre au calcul, en
 * revanche : il change ce qu'il faut couper, et le plan doit se dire obsolète.
 *
 * Par identifiant et non par date : une collecte date ses disparitions du début de son
 * passage et les écrit plus tard, si bien qu'aucune date ne dit ce qu'une confirmation a vu.
 *
 * Ce qui ne fait qu'informer, les comptes par ressemblance et les systèmes sans connecteur,
 * se lit au présent : un encart qui renverrait vers un compte disparu n'aurait rien à faire.
 */
async function systemesDeLaPersonne(
  personId: string,
  lus: LecturesDuPlan | undefined,
): Promise<ComptesDuDepart> {
  const [identites, fiche] = await Promise.all([
    prisma.externalIdentity.findMany({
      where: { personId, ...vivantOuLu(lus?.identites) },
      select: {
        id: true,
        provider: true,
        externalId: true,
        handle: true,
        matchMethod: true,
        vanishedAt: true,
        grants: {
          where: vivantOuLu(lus?.acces),
          select: {
            id: true,
            role: true,
            resource: { select: { externalId: true, label: true } },
          },
        },
      },
    }),
    prisma.person.findUnique({
      where: { id: personId },
      select: { primaryEmail: true, communicationEmail: true, source: true },
    }),
  ]);

  const accesParSysteme = new Map<string, ObservedAccess[]>();
  for (const identite of identites) {
    // Une ressemblance n'ouvre aucune coupure : la même règle qu'au-dessus, appliquée à ce
    // qu'on transmet, sans quoi un connecteur proposerait de couper l'accès d'un homonyme.
    if (!autoriseUneRevocation(identite.matchMethod)) {
      continue;
    }
    const vus = accesParSysteme.get(identite.provider) ?? [];
    for (const acces of identite.grants) {
      vus.push({
        identityExternalId: identite.externalId,
        identityHandle: identite.handle,
        resourceExternalId: acces.resource.externalId,
        resourceLabel: acces.resource.label,
        role: acces.role,
      });
    }
    accesParSysteme.set(identite.provider, vus);
  }

  const adresse = (fiche ? adresseProuvee(fiche) : null) ?? undefined;

  return {
    accesParSysteme,
    ...(adresse === undefined ? {} : { adresse }),
    revocables: systemesDuDepart(
      identites.map((identite) => ({ provider: identite.provider, methode: identite.matchMethod })),
    ).revocables,
    ...(({ observes, nonConfirmes }) => ({ observes, nonConfirmes }))(
      systemesDuDepart(
        identites
          .filter((identite) => identite.vanishedAt === null)
          .map((identite) => ({ provider: identite.provider, methode: identite.matchMethod })),
      ),
    ),
    comptes: identites.map((identite) => ({
      provider: identite.provider,
      externalId: identite.externalId,
      revocable: autoriseUneRevocation(identite.matchMethod),
    })),
    lus: {
      identites: identites.map(({ id }) => id),
      acces: identites.flatMap(({ grants }) => grants.map(({ id }) => id)),
    },
  };
}

/**
 * Les connecteurs qu'un plan interroge, et ce ne sont pas les mêmes dans les deux
 * sens.
 *
 * Pour un départ, ceux où la personne est observée avec un rattachement sûr : une
 * ressemblance ne coupe rien. Plus ceux dont le contrat porte `departSansCompte`, parce
 * que l'absence de compte relevé n'y prouve pas l'absence de compte. Plus ceux où elle
 * détient un engagement, qui n'est par définition dans aucun relevé : quelqu'un détenant un jeton sans être collaborateur d'aucune application ne
 * serait observé nulle part, le connecteur ne serait pas interrogé, et l'engagement
 * retomberait dans le trou muet que la clé existe pour boucher.
 *
 * Pour une arrivée, tous ceux qui savent donner un accès, sans regarder ce qui est
 * déjà là : un compte déjà ouvert se pointe « déjà présent », il ne fait pas
 * disparaître l'étape qui l'exigeait. Aucune identité n'entre donc dans ce filtre,
 * et une ressemblance n'y produit pas davantage d'étape que dans l'autre sens.
 */
function interroge(
  sens: SensDossier,
  connecteur: Connector,
  presente: ReadonlySet<string>,
  engages: ReadonlySet<string>,
  possede: ReadonlySet<string>,
): boolean {
  if (sens === "OFFBOARDING") {
    const cle = connecteur.contract.key;
    return (
      connecteur.contract.departSansCompte === true ||
      presente.has(cle) ||
      engages.has(cle) ||
      possede.has(cle)
    );
  }
  return connecteur.contract.capabilities.grant !== undefined;
}

export interface PlanCalcule {
  sens: GenreDossier;
  /** Les étapes retenues, chacune avec son origine et son rang de lecture. */
  etapes: readonly EtapeAssemblee[];
  /**
   * Ce qui n'a pas été retenu, et pourquoi : un geste déjà demandé ailleurs, ou une
   * étape de startup que l'incubateur n'admet pas. Rien n'est écarté en silence.
   */
  ecartees: readonly EtapeEcartee[];
  empreinte: string;
  /**
   * Les systèmes qu'un connecteur a interrogés pour ce plan, et ils ne se choisissent
   * pas de la même façon dans les deux sens : au départ, ceux que retient
   * `interroge`, avec ou sans compte constaté ; à l'arrivée, ceux qui déclarent savoir donner,
   * sans qu'aucun compte n'ait été regardé et sans qu'aucune étape n'en sorte encore.
   */
  systemes: readonly string[];
  /** Systèmes où elle a un compte, mais qu'aucun connecteur ne sait traiter. */
  sansConnecteur: readonly string[];
  /**
   * Systèmes couverts par un connecteur où elle a un compte qu'aucune étape ne peut
   * viser, faute d'un rattachement sûr. Sans cette liste, le plan se tairait sur eux
   * et son silence passerait pour une absence de compte.
   */
  nonConfirmes: readonly string[];
  /**
   * Ce qui empêche d'enregistrer ce plan : un accès de profil qui ne s'applique pas,
   * un scope qu'aucun schéma n'accepte, un rôle à risque élevé sans échéance. Non
   * vide, aucune étape ne sort, et c'est la construction qui échoue et non
   * l'exécution : refuser plus tard laisserait un plan confirmé que personne ne peut
   * exécuter.
   */
  refus: readonly RefusDOctroi[];
  /**
   * Les comptes et les accès lus, qu'une confirmation fige sur le plan. Absent d'un calcul
   * qui n'en lit aucun, un geste hors dossier.
   */
  lus?: LecturesDuPlan;
}

/** Les accès des étapes d'entrée du modèle, et ceux des profils cochés un par un. */
async function octroisDuModele(
  libre: ModeleApplique,
  etapes: readonly EtapeAAcces[],
  profils: ProfilsResolus,
  personId: string,
  username: string,
  maintenant: Date,
): Promise<OctroiCalcule> {
  const { profils: desEtapes, sansScope } = profilsDesEtapes(etapes, libre.choix);

  if (sansScope.length > 0) {
    return {
      etapes: [],
      refus: sansScope.map(({ cle, titre, acces }) => ({
        profil: cle,
        etape: titre,
        acces: 0,
        systeme: acces.systeme ?? "",
        motif:
          "aucun périmètre n'a été choisi. Fermez ce dossier, puis appliquez de nouveau le modèle à la personne.",
      })),
    };
  }

  const demandes = [...desEtapes, ...profilsRetenus(profils.profils, libre.choix)];
  if (demandes.length === 0) {
    return AUCUN_OCTROI;
  }

  const calcules = await octroisDesProfils(demandes, personId, username, maintenant);
  const titres = new Map(desEtapes.map(({ key, label }) => [key, label]));

  return {
    ...calcules,
    refus: calcules.refus.map((refus) => {
      const etape = titres.get(refus.profil);
      return etape === undefined ? refus : { ...refus, etape };
    }),
  };
}

/**
 * Ce qu'il faudrait faire pour donner ou pour retirer ses accès à quelqu'un : ce que
 * les modèles déclarent, ce que les connecteurs disent aujourd'hui, et ce que les profils
 * du dossier apportent. Ne touche à rien, ni ici ni ailleurs.
 *
 * Les profils donnent leurs accès à une arrivée et leurs étapes déclarées dans les deux
 * sens : un départ retire ce qui est observé, jamais ce qu'un profil aurait dû donner.
 * Un dossier sans profil est licite.
 *
 * Ils arrivent par paramètre plutôt que d'être lus ici, pour que l'appelant qui recalcule
 * un plan à l'exécution passe exactement ceux que le dossier porte : lire la politique
 * au fond de cette fonction ferait dépendre l'empreinte d'un fichier plutôt que du
 * dossier.
 */
export async function calculerPlan(
  sens: GenreDossier,
  personId: string,
  username: string,
  maintenant: Date,
  profils: ProfilsResolus = AUCUN_PROFIL,
  /**
   * L'instant auquel les tolérances se jugent, quand il n'est pas le présent.
   *
   * Un plan confirmé rejoue les siennes telles qu'elles étaient à sa confirmation. Sans
   * ça, une tolérance posée ou expirée depuis déplacerait l'empreinte recalculée au
   * démarrage de l'exécution, et le plan ne partirait plus sans être repris puis
   * confirmé une seconde fois.
   */
  tolerancesAu?: Date | undefined,
  /** Ce que le calcul confirmé a lu, pour un plan confirmé recalculé. */
  lus?: LecturesDuPlan | undefined,
  /** Le modèle libre appliqué, pour un dossier `CUSTOM` et pour lui seul. */
  libre: ModeleApplique | null = null,
): Promise<PlanCalcule> {
  // Les comptes observés ne disent rien de ce qu'il faut donner : les lire pour une
  // arrivée serait une requête pour rien, et les afficher ferait passer un accès
  // existant pour un manque.
  const constates =
    sens === "OFFBOARDING" ? await systemesDeLaPersonne(personId, lus) : AUCUN_SYSTEME;
  const adresse = constates.adresse;
  const presente = new Set(constates.revocables);

  // Au même instant que les tolérances, et gelé pour la même raison : un engagement dont le
  // terme tombe entre la confirmation et l'exécution, ou qu'un geste ouvre pendant ce
  // même intervalle, déplacerait l'empreinte, et le plan deviendrait inexécutable sans
  // issue, le recalcul n'étant ouvert qu'à un brouillon. L'instant borne donc l'ensemble
  // des lignes autant que leur terme, ce dont `engagementsOuverts` répond.
  const engagements =
    sens === "OFFBOARDING" ? await engagementsOuverts(personId, tolerancesAu ?? maintenant) : [];

  const parSysteme = new Map<string, OpenEngagement[]>();
  for (const { systemKey, ...engagement } of engagements) {
    parSysteme.set(systemKey, [...(parSysteme.get(systemKey) ?? []), engagement]);
  }
  const engages = new Set(parSysteme.keys());

  const objets =
    sens === "OFFBOARDING"
      ? await objetsDeLaPersonne(personId, lus, tolerancesAu !== undefined || lus !== undefined)
      : AUCUN_OBJET;
  const agissants = referencesAgissantes(objets.lignes);
  const possede = new Set(agissants.keys());

  // Le sens n'est testé que pour épargner une requête : une arrivée ne lit aucun compte,
  // donc elle n'a rien à écarter même si on la laissait passer ici.
  const derogations =
    sens === "OFFBOARDING"
      ? (await derogationsApplicables(tolerancesAu ?? maintenant)).applicables
      : [];
  const tolerances = systemesEntierementToleres(constates.comptes, derogations);

  const ctx: RunContext = {
    runId: randomUUID(),
    now: maintenant,
    // Calculer n'écrit nulle part, mais le contexte le dit quand même : un
    // connecteur qui sonderait le système cible pour affiner son plan doit savoir
    // qu'il n'a le droit de rien changer.
    dryRun: !env.ACTIONS_ENABLED,
    audit,
  };

  const proposees: PlannedStep[] = [];
  const systemes: string[] = [];

  for (const connecteur of CONNECTEURS) {
    // Un modèle libre ne prend que les accès choisis, un par un : ce qu'un connecteur
    // rend ici est le retrait total d'un départ, ou l'octroi de base d'une arrivée.
    if (sens === "CUSTOM" || !interroge(sens, connecteur, presente, engages, possede)) {
      continue;
    }

    systemes.push(connecteur.contract.key);
    // Sans scope : ce qu'un connecteur rend ici est ce qu'une arrivée exige quels que
    // soient les profils. Ce qui en dépend passe par `octroisDesProfils`, qui porte
    // le scope validé, et les deux voies ne doivent jamais proposer le même geste.
    proposees.push(
      ...(await connecteur.plan(
        {
          kind: INTENTION[sens],
          subject: {
            kind: "person",
            username,
            ...(adresse === undefined ? {} : { email: adresse }),
            ...(constates.accesParSysteme.has(connecteur.contract.key)
              ? { acces: constates.accesParSysteme.get(connecteur.contract.key) }
              : {}),
            ...(parSysteme.has(connecteur.contract.key)
              ? { engagements: parSysteme.get(connecteur.contract.key) }
              : {}),
            ...(agissants.has(connecteur.contract.key)
              ? { references: agissants.get(connecteur.contract.key) }
              : {}),
          },
        },
        ctx,
      )),
    );
  }

  const declarees = await etapesDeclarees(personId, sens, maintenant, profils.cles, libre);

  const octrois =
    sens === "CUSTOM" && libre !== null
      ? await octroisDuModele(libre, declarees.acces, profils, personId, username, maintenant)
      : sens === "ONBOARDING" && profils.profils.length > 0
        ? await octroisDesProfils(profils.profils, personId, username, maintenant)
        : AUCUN_OCTROI;

  const retraits =
    sens === "CUSTOM" && libre !== null
      ? await retraitsDuModele(personId, username, libre.choix.retraits, declarees.acces, lus)
      : AUCUN_RETRAIT;

  proposees.push(...octrois.etapes, ...retraits.etapes);

  // L'ordre dans lequel les origines sont fournies n'a aucun effet : `assembler`
  // retrie par rang d'origine, sans quoi l'empreinte suivrait l'appelant.
  const assemblage = assembler({
    origines: [...declarees.origines, { origine: "connecteur", etapes: proposees }],
  });

  // Après l'assemblage et non en sautant le connecteur : l'étape écartée porte alors le
  // libellé exact du geste supprimé, là où un système absent du calcul ne laisserait
  // qu'un trou. Une étape déclarée n'est jamais atteinte, sa clé de système valant la
  // constante des modèles et non celle d'un connecteur.
  const retenues: EtapeAssemblee[] = [];
  const tolerees: EtapeEcartee[] = [];
  for (const assemblee of assemblage.etapes) {
    const couvrante =
      tolerances.get(assemblee.etape.systemKey) ??
      toleranceDuCompteVise(assemblee.etape, derogations);
    if (couvrante === undefined) {
      // Renuméroté plutôt que conservé : le rang de lecture se dit strictement croissant
      // sur les étapes retenues, et un trou ferait mentir une liste numérotée.
      retenues.push({ ...assemblee, ordre: retenues.length });
      continue;
    }
    tolerees.push({
      etape: assemblee.etape,
      origine: assemblee.origine,
      raison: "tolere",
      detail: couvrante.raison,
    });
  }

  const couverts = new Set(CONNECTEURS.map((connecteur) => connecteur.contract.key));

  return {
    sens,
    etapes: retenues,
    // Les neutralisées d'abord : une étape que l'incubateur n'admet pas n'est jamais
    // arrivée jusqu'au dédoublonnage, et les taire ferait de l'autorisation refermée
    // une panne muette.
    ecartees: [...declarees.ecartees, ...assemblage.ecartees, ...tolerees],
    // Sur les étapes nues, avant que l'enregistrement ne suffixe leurs clés
    // d'idempotence : hacher après suffixage donnerait à deux plans du même dossier
    // des empreintes incomparables, et un plan confirmé se dirait obsolète tout seul.
    empreinte: empreinteDuPlan(retenues.map(({ etape }) => etape)),
    systemes,
    // Sur tous les systèmes observés et non sur les seuls révocables : un compte que
    // rien ici ne sait traiter est à traiter dehors, que son rattachement soit sûr
    // ou non.
    sansConnecteur: constates.observes.filter((provider) => !couverts.has(provider)),
    nonConfirmes: constates.nonConfirmes.filter((provider) => couverts.has(provider)),
    refus: [...octrois.refus, ...ouverturesRetirees(octrois.etapes, retraits.vises)],
    lus: {
      identites: [...constates.lus.identites, ...retraits.lus.identites],
      acces: [...constates.lus.acces, ...retraits.lus.acces],
      references: objets.ids,
    },
  };
}

export interface DossierOuvert {
  id: string;
  deja: boolean;
  /**
   * Ceux que le dossier porte, qui diffèrent des profils demandés quand il était déjà
   * ouvert : son plan se calcule sur les siens, faute de quoi il naîtrait périmé.
   */
  profileKeys: string[];
  /** Celui que le dossier porte, pour la même raison que ses profils. */
  modele: ModeleApplique | null;
}

/**
 * Les profils de la dernière arrivée close de chacun, par identifiant de personne. Une
 * personne absente de la table n'a aucune arrivée close.
 */
export async function profilsDesDernieresArrivees(
  personIds: readonly string[],
): Promise<Map<string, readonly string[]>> {
  const arrivees = await prisma.accessCase.findMany({
    where: { personId: { in: [...personIds] }, kind: "ONBOARDING", state: "DONE" },
    // Un dossier clos avant que la date de clôture existe n'en porte pas, et PostgreSQL
    // range les NULL en tête d'un tri décroissant.
    orderBy: [{ closedAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
    distinct: ["personId"],
    select: { personId: true, profileKeys: true },
  });

  return new Map(arrivees.map(({ personId, profileKeys }) => [personId, profileKeys]));
}

/**
 * Ouvre un dossier, ou rend celui qui est déjà ouvert.
 *
 * Un seul dossier vivant par personne et par sens : deux dossiers concurrents pour
 * un même départ produiraient deux plans, deux approbations, et deux façons de
 * croire que l'affaire est réglée. Par sens, parce qu'une arrivée et un départ ne se
 * gênent pas : quelqu'un qui revient a un départ clos derrière lui, et rien
 * n'interdit qu'on prépare son retour pendant qu'on solde sa sortie.
 *
 * La lecture avant création ne suffit pas : deux ouvertures simultanées la passent
 * toutes les deux. Un index partiel la double en base, et la course s'y résout comme
 * elle se serait résolue une milliseconde plus tôt, en rendant le dossier gagnant.
 */
export async function ouvrirDossier(
  personId: string,
  sens: SensDossier,
  effectiveDate: Date | null,
  /**
   * Les profils que ce dossier applique. Ils se figent à l'ouverture parce que le
   * recalcul doit les retrouver : un plan recalculé sans eux ne porterait aucune de
   * leurs étapes et se dirait obsolète tout seul.
   */
  profileKeys: readonly string[] = [],
): Promise<DossierOuvert> {
  return ouvrirOuRendre(
    { personId, kind: sens },
    {
      personId,
      kind: sens,
      state: etatDeNaissance(sens),
      ...(effectiveDate ? { effectiveDate } : {}),
      profileKeys: clesDeProfils(profileKeys),
    },
  );
}

const SELECTION_OUVERTURE = {
  id: true,
  profileKeys: true,
  kind: true,
  templateId: true,
  leftStartup: true,
  choices: true,
  joinedStartup: true,
} satisfies Prisma.AccessCaseSelect;

async function ouvrirOuRendre(
  unicite: Prisma.AccessCaseWhereInput,
  data: Prisma.AccessCaseUncheckedCreateInput,
): Promise<DossierOuvert> {
  const vivant = () =>
    prisma.accessCase.findFirst({
      where: { ...unicite, state: { in: [...ETATS_VIVANTS] } },
      select: SELECTION_OUVERTURE,
    });
  const rendre = (
    ligne: Prisma.AccessCaseGetPayload<{ select: typeof SELECTION_OUVERTURE }>,
    deja: boolean,
  ): DossierOuvert => ({
    id: ligne.id,
    profileKeys: ligne.profileKeys,
    modele: modeleDuDossier(ligne),
    deja,
  });

  const ouvert = await vivant();

  if (ouvert) {
    return rendre(ouvert, true);
  }

  try {
    return rendre(await prisma.accessCase.create({ data, select: SELECTION_OUVERTURE }), false);
  } catch (erreur) {
    if (!(erreur instanceof Prisma.PrismaClientKnownRequestError) || erreur.code !== "P2002") {
      throw erreur;
    }

    const gagnant = await vivant();

    if (!gagnant) {
      throw erreur;
    }

    return rendre(gagnant, true);
  }
}

/**
 * Applique un modèle libre à une personne, ou rend le dossier qui l'applique déjà.
 *
 * Le dossier garde le nom du modèle à côté de sa référence : la suppression du modèle
 * vide la seconde, et un dossier clos doit encore dire ce qu'il a appliqué.
 */
export async function ouvrirDossierLibre(
  personId: string,
  modele: ModeleApplique & { nom: string },
  profileKeys: readonly string[],
): Promise<DossierOuvert> {
  return ouvrirOuRendre(
    { personId, kind: "CUSTOM", templateId: modele.templateId },
    {
      personId,
      kind: "CUSTOM",
      state: etatDeNaissance("CUSTOM"),
      templateId: modele.templateId,
      templateLabel: modele.nom,
      leftStartup: modele.quittee,
      joinedStartup: modele.rejointe,
      choices: modele.choix as Prisma.InputJsonObject,
      profileKeys: clesDeProfils(profileKeys),
    },
  );
}

/** Ce qu'un dossier garde du modèle libre qu'il applique. */
export interface ChoixDuDossier {
  kind: GenreDossier;
  templateId: string | null;
  leftStartup: string | null;
  joinedStartup: string | null;
  choices: unknown;
}

export function modeleDuDossier(dossier: ChoixDuDossier): ModeleApplique | null {
  return dossier.kind === "CUSTOM" && dossier.templateId !== null
    ? {
        templateId: dossier.templateId,
        quittee: dossier.leftStartup,
        rejointe: dossier.joinedStartup,
        choix: lireChoixDAcces(dossier.choices),
      }
    : null;
}

/** Un dossier dont le modèle a été supprimé garde son plan, et ne se recalcule plus. */
export function modeleSupprime(dossier: Pick<ChoixDuDossier, "kind" | "templateId">): boolean {
  return dossier.kind === "CUSTOM" && dossier.templateId === null;
}

/**
 * Assez de tentatives pour que deux clics simultanés se rangent, pas assez pour qu'une
 * boucle d'écriture continue accapare la requête : au-delà, le pointage suivant
 * reposera l'état de toute façon.
 */
const TENTATIVES_DETAT = 5;

/**
 * Repose l'état d'un plan sur ce que ses étapes disent maintenant.
 *
 * La relecture suit l'écriture au lieu de la précéder, et c'est tout l'objet de cette
 * fonction : deux pointages simultanés sur deux étapes du même plan calculaient sinon
 * chacun sur une photo prise avant que l'autre n'écrive, et le dernier posait un état
 * que le détail dément, « en cours » sur un plan dont plus rien n'attend.
 *
 * L'état et les étapes se lisent d'une seule requête : lus séparément, l'état
 * servirait de témoin à une photo qu'il n'a pas vue, et la condition d'écriture ne
 * garderait plus rien.
 *
 * Le conflit se rejoue plutôt qu'il ne s'abandonne, à la différence des trois autres
 * courses de ce dépôt : celles-là résolvent un doublon, où le gagnant a raison et le
 * perdant n'a plus rien à faire. Ici le perdant porte une étape que le gagnant n'a pas
 * vue, et renoncer laisserait l'état muet sur elle.
 */
export async function reposerLEtatDuPlan(planId: string): Promise<void> {
  for (let tentative = 0; tentative < TENTATIVES_DETAT; tentative += 1) {
    const plan = await prisma.plan.findUnique({
      where: { id: planId },
      select: { state: true, steps: { select: { state: true, validation: true } } },
    });

    // Un plan remplacé le reste : une exécution ou un pointage qui finit après la reprise
    // le remettrait en cours, à côté de celui qui l'a remplacé.
    if (!plan || plan.state === "EXPIRED" || plan.state === "STALE") {
      return;
    }

    const { count } = await prisma.plan.updateMany({
      where: { id: planId, state: plan.state },
      data: {
        state: etatApresPointage(
          plan.steps.map((etape) => ({
            etat: etape.state as EtatEtape,
            validation: etape.validation as EtatValidation,
          })),
        ),
      },
    });

    if (count > 0) {
      return;
    }
  }
}

/**
 * Ce qu'un refus de construction dit, et il nomme tout ce qu'il faut pour le corriger :
 * le profil, le rang de l'accès dans sa liste, le système, et le motif.
 */
export function messageDeRefus(refus: readonly RefusDOctroi[]): string {
  const lignes = refus.map((motif) =>
    motif.etape === undefined
      ? `  profil « ${motif.profil} », accès n°${motif.acces + 1} sur ${motif.systeme} : ${motif.motif}`
      : `  étape « ${motif.etape} », accès sur ${motif.systeme} : ${motif.motif}`,
  );

  return `Ce plan ne peut pas être construit :\n${lignes.join("\n")}`;
}

/**
 * D'où un plan tient son existence, et il n'en a qu'une : un dossier, ou une personne visée
 * avec ce qu'un opérateur a demandé pour elle.
 *
 * Une union discriminée et non trois paramètres facultatifs, pour une raison mécanique :
 * trois facultatifs laissent écrire un plan `MANUAL_OP` portant un dossier, et le typecheck
 * n'aurait rien à dire.
 */
export type AncrageDeDossier = {
  kind: GenreDossier;
  accessCaseId: string;
};

export type AncrageDuPlan =
  | AncrageDeDossier
  | { kind: "MANUAL_OP"; subjectId: string; intention: IntentionDUnGeste };

/** Ce qu'une étape reprise garde de son pointage : la déclaration, son auteur et sa date. */
export const COLONNES_DE_POINTAGE = {
  state: true,
  executedAt: true,
  attempts: true,
  lastError: true,
  declaredBy: true,
  reponse: true,
  validation: true,
  validatedBy: true,
  validatedAt: true,
  validationNote: true,
  retryable: true,
  grantExpiresAt: true,
} as const satisfies Prisma.PlanStepSelect;

export type PointageRepris = Prisma.PlanStepGetPayload<{ select: typeof COLONNES_DE_POINTAGE }>;

function pointageRepris(pointage: PointageRepris | undefined): Partial<PointageRepris> {
  if (!pointage) {
    return {};
  }
  return {
    state: pointage.state,
    executedAt: pointage.executedAt,
    attempts: pointage.attempts,
    lastError: pointage.lastError,
    declaredBy: pointage.declaredBy,
    reponse: pointage.reponse,
    validation: pointage.validation,
    validatedBy: pointage.validatedBy,
    validatedAt: pointage.validatedAt,
    validationNote: pointage.validationNote,
    retryable: pointage.retryable,
    grantExpiresAt: pointage.grantExpiresAt,
  };
}

/**
 * Fige un plan calculé. Chaque étape stocke la photo de ce qu'elle engage, jamais
 * une référence : ce qui a été approuvé doit rester lisible tel quel dans deux ans,
 * même si la ressource visée a changé de nom depuis.
 *
 * Un plan porteur du moindre refus ne s'écrit pas, et la garde vit ici plutôt que chez
 * l'appelant : un profil dont un accès ne s'applique pas n'ouvre pas les autres à
 * moitié, et un appelant qui oublierait de regarder `refus` enregistrerait sinon un
 * plan amputé sans que rien ne le signale.
 */
export async function enregistrerPlan(
  ancrage: AncrageDuPlan,
  calcule: PlanCalcule,
  createdBy: string,
  maintenant: Date,
  /**
   * Le client d'une transaction en cours, quand l'appelant en ouvre une. Le recalcul
   * remplace un plan puis en enregistre un neuf : séparées, une panne entre les deux
   * laisse le plan remplacé comme plan le plus récent, et le dossier sans autre issue
   * que l'annulation.
   */
  client: Prisma.TransactionClient | typeof prisma = prisma,
  /** Les pointages repris du plan remplacé, par clé d'idempotence sans suffixe de plan. */
  reports: ReadonlyMap<string, PointageRepris> = new Map(),
): Promise<string> {
  if (calcule.refus.length > 0) {
    throw new Error(messageDeRefus(calcule.refus));
  }

  // Le seul garde de la répartition des rôles, la base n'en portant aucun : elle est
  // écrite ici et nulle part ailleurs, donc c'est ici qu'une combinaison impossible
  // doit mourir. Plus loin, elle attendrait pour toujours un validateur qui ne peut
  // pas exister.
  exigerDesCombinaisonsValides(calcule.etapes.map(({ etape }) => etape));

  const expiresAt = new Date(maintenant.getTime() + VALIDITE_JOURS * 24 * 60 * 60_000);

  // L'identifiant est tiré ici pour entrer dans les clés d'idempotence, uniques en
  // base. Les suffixer par le dossier donnerait les mêmes clés à deux plans successifs
  // du même dossier, ce qui interdirait d'en recalculer un après péremption.
  const planId = randomUUID();

  const plan = await client.plan.create({
    data: {
      id: planId,
      kind: ancrage.kind,
      ...(ancrage.kind === "MANUAL_OP"
        ? { subjectId: ancrage.subjectId, intent: ancrage.intention as object }
        : { accessCaseId: ancrage.accessCaseId }),
      state: "DRAFT",
      planDigest: calcule.empreinte,
      createdBy,
      expiresAt,
      steps: {
        create: calcule.etapes.map(({ etape, ordre }) => ({
          systemKey: etape.systemKey,
          tier: etape.tier,
          capability: etape.capability,
          action: etape.action,
          label: etape.label,
          ordre,
          params: etape.params as object,
          riskLevel: RISQUE[etape.riskLevel],
          expectedState: (etape.expectedState ?? {}) as object,
          idempotencyKey: `${etape.idempotencyKey}:${planId}`,
          // Recopie directe, sans table de traduction : `Acteur` et `StepActor`
          // portent les mêmes littéraux, comme `EtatEtape` et `StepState`. Le détour
          // par un dictionnaire d'identité aurait été une liste de plus à tenir à
          // jour, pas une garde.
          ...(etape.expectedActor ? { expectedActor: etape.expectedActor } : {}),
          ...(etape.validationBy ? { validationBy: etape.validationBy } : {}),
          ...(etape.grantExpiresAt ? { grantExpiresAt: etape.grantExpiresAt } : {}),
          ...(etape.manual ? { manual: etape.manual as object } : {}),
          ...(etape.template ? { template: etape.template as object } : {}),
          ...(etape.engagementKey ? { engagementKey: etape.engagementKey } : {}),
          ...pointageRepris(reports.get(etape.idempotencyKey)),
          // Depuis l'ancrage et jamais depuis la `PlannedStep`, qui n'en porte pas : le
          // profil est la justification d'une arrivée, un geste n'a pas de profil d'où la
          // déduire, et c'est l'opérateur qui l'a écrite.
          ...(ancrage.kind === "MANUAL_OP"
            ? { justification: ancrage.intention.justification }
            : {}),
        })),
      },
    },
    select: { id: true },
  });

  return plan.id;
}

/**
 * Le plan d'un dossier qu'on vient d'ouvrir, ou dont l'ouverture s'etait interrompue
 * avant d'en ecrire un.
 *
 * Compter les plans avant d'en ecrire un ne suffit pas : deux ouvertures simultanees
 * comptent toutes les deux zero, et tout le calcul s'ecoule entre ce comptage et
 * l'ecriture. Un index partiel double la garde en base, comme pour le dossier lui-meme,
 * et la course s'y resout en gardant le plan gagnant.
 *
 * Le rattrapage vit ici et non dans `enregistrerPlan` : le recalcul remplace un plan
 * avant d'en ecrire un autre, sous transaction, et une violation d'unicite y dirait que
 * le remplacement n'a pas eu lieu. L'avaler la-bas murerait le dossier au lieu de
 * defaire la transaction.
 */
export async function enregistrerPlanDOuverture(
  ancrage: AncrageDeDossier,
  calcule: PlanCalcule,
  createdBy: string,
  maintenant: Date,
): Promise<void> {
  try {
    await enregistrerPlan(ancrage, calcule, createdBy, maintenant);
  } catch (erreur) {
    if (!(erreur instanceof Prisma.PrismaClientKnownRequestError) || erreur.code !== "P2002") {
      throw erreur;
    }

    // Meme prudence que sur le dossier : sans plan derriere, la collision ne vient pas
    // d'une course, et l'avaler annoncerait un geste abouti sans rien pour le porter.
    if ((await prisma.plan.count({ where: { accessCaseId: ancrage.accessCaseId } })) === 0) {
      throw erreur;
    }
  }
}
