import { z } from "zod";
import { enKebab, fragmentDAdresse } from "@/core/compte-de-service";
import {
  type CollectError,
  type CollectResult,
  type Connector,
  type ConnectorContract,
  type Diagnosis,
  type NonEmptyArray,
  nommerLesRoles,
  type ObservedAccess,
  type ObservedGrant,
  type ObservedIdentity,
  type PlannedStep,
  type PrecheckResult,
  type RunContext,
  type StepOutcome,
  type SubjectRef,
} from "@/core/connector";
import { lireChaque } from "@/core/lecture";
import { env } from "@/lib/env";

/**
 * Trois hôtes sont publiés par Notion selon les pages, et les trois répondent. Celui-ci
 * est le seul qui ait été éprouvé, et `meta.location` des réponses, qui en désigne un
 * autre, n'est pas suivi : rien ne garantit qu'il reste servi.
 */
const HOTE = "https://api.notion.com/scim/v2";

const CREDENTIAL = "notion:scim";

/** Notion n'expose pas d'adresse par membre : l'opérateur atterrit sur la liste. */
const MEMBRES = "https://www.notion.so/settings/members";

const RUNBOOK =
  "Retirer la personne dans Paramètres > Membres du workspace Notion, puis vérifier qu'elle ne figure plus dans la liste. Le propriétaire qui a créé le jeton SCIM ne se retire pas par ce chemin, et les invités n'y figurent pas.";

/**
 * Une lecture qui tombe ne devient pas manuelle, elle cesse : ce runbook dit quoi vérifier
 * pour que la collecte reparte, et non comment relever des sièges à la main.
 */
const RUNBOOK_LECTURE =
  "Vérifier que le jeton SCIM répond encore. Un nouveau se génère depuis les paramètres de l'organisation, avec le compte de service propriétaire. La collecte se relance par « pnpm sync ».";

const RUNBOOK_OCTROI =
  "Inviter la personne dans Paramètres > Membres du workspace Notion, sur son adresse beta.gouv, puis vérifier qu'elle figure dans la liste des membres. Une invitation non acceptée y apparaît déjà, et vaut accès accordé.";

const PAR_PAGE = 100;

/** Large pour une page de cent fiches, court devant une nuit de collecte bloquée. */
const DELAI_MS = 15_000;

/**
 * Dix pages valent mille sièges, bien au-delà du parc réel. La borne existe parce
 * qu'un `totalResults` menteur ferait boucler sans fin, et signaler l'anomalie vaut
 * mieux que de rendre un inventaire tronqué pour complet.
 */
const PAGES_MAX = 10;

const EXTENSION = "urn:ietf:params:scim:schemas:extension:notion:2.0:User";

/**
 * Calé sur ce que l'instance rend, jamais sur ce que la RFC promet. Sont requis les
 * seuls champs sans lesquels l'identité n'existe pas : un champ exigé à tort ferait
 * écarter la fiche, donc la ferait dater comme disparue au passage suivant.
 *
 * `name` n'est pas déclaré du tout : le test de contrat a établi que sur le parc réel,
 * aucun de ses sous-champs n'est garanti, pas même `formatted`. Le nom d'affichage se
 * lit de toute façon sur la fiche de la personne, pas sur le compte. `meta` et
 * `photos` ne sont pas déclarés non plus, leurs horodatages étant des chaînes de
 * chiffres que Notion annonce lui-même comme dénuées de sens.
 */
const utilisateurSchema = z.object({
  id: z.string().min(1),
  userName: z.string().min(1),
  emails: z.array(z.object({ value: z.string().nullish() })).nullish(),
  active: z.boolean().nullish(),
  // Une chaîne libre et non une énumération : Notion a ajouté `restricted_member`
  // sans prévenir, et un rôle inconnu ferait écarter la fiche entière, donc dater
  // comme disparu quelqu'un dont le seul tort serait d'avoir un rôle neuf.
  [EXTENSION]: z.object({ role: z.string().min(1).nullish() }).nullish(),
});

type UtilisateurScim = z.infer<typeof utilisateurSchema>;

/** `Resources` reste en `unknown` pour que chaque entrée soit triée séparément. */
const enveloppeSchema = z.object({
  totalResults: z.number().int().nonnegative(),
  Resources: z.array(z.unknown()).optional(),
});

/**
 * La lecture distante, séparée de l'assemblage : ce qui appelle le réseau d'un côté,
 * ce qui décide de l'autre, faute de quoi le connecteur ne se teste pas sans jeton.
 */
export type LecteurScim = (startIndex: number, count: number) => Promise<unknown>;

export interface LectureMembres {
  membres: UtilisateurScim[];
  /**
   * Entrées reçues dans les enveloppes, illisibles comprises. C'est ce nombre qui se
   * compare à `totalResults` et détecte une troncature, jamais celui des identités
   * rendues : les confondre ferait passer une page illisible pour une page absente.
   */
  recus: number;
  total: number | null;
  erreurs: CollectError[];
  /** Vrai quand aucune enveloppe n'a pu être lue, donc qu'il n'y a rien à écrire. */
  fatale: boolean;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function lireTout(startIndex: number, count: number): Promise<unknown> {
  const jeton = env.NOTION_SCIM_TOKEN;
  if (!jeton) {
    throw new Error("aucun jeton SCIM configuré");
  }

  const reponse = await fetch(`${HOTE}/Users?startIndex=${startIndex}&count=${count}`, {
    headers: { authorization: `Bearer ${jeton}`, accept: "application/scim+json" },
    // `fetch` n'a aucun délai par défaut : une réponse qui ne vient jamais gèlerait la
    // collecte entière, qui tourne la nuit sans personne pour la relancer. Un abandon
    // remonte comme n'importe quelle erreur de lecture, donc en run non `ok`.
    signal: AbortSignal.timeout(DELAI_MS),
  });

  if (!reponse.ok) {
    throw new Error(`${reponse.status} ${reponse.statusText}`);
  }

  return reponse.json();
}

/**
 * SCIM annonce son total, ce qui vaut mieux que la fin de page incomplète dont GitHub
 * doit se contenter : on redemande tant que le cumul reçu reste sous ce total. Une
 * enveloppe vide arrête aussi la boucle, sinon un total menteur la ferait tourner.
 *
 * Le serveur déclare ne pas savoir trier, si bien que l'ordre entre deux pages n'est
 * garanti par rien. Une fiche qui glisse d'une page à l'autre entre deux requêtes est
 * alors vue deux fois pendant qu'une autre n'est jamais vue, et les deux s'annulent
 * dans le compte d'entrées reçues : le total tomberait juste sur un inventaire
 * incomplet. D'où la détection du doublon lui-même, qui est le seul signe observable
 * de ce désordre, et qui force la collecte en partielle plutôt que de la laisser
 * conclure.
 */
export async function lireMembres(lire: LecteurScim): Promise<LectureMembres> {
  const lecture: LectureMembres = {
    membres: [],
    recus: 0,
    total: null,
    erreurs: [],
    fatale: false,
  };

  const vus = new Set<string>();
  let pagesLues = 0;
  let startIndex = 1;

  for (let page = 1; page <= PAGES_MAX; page += 1) {
    let brut: unknown;
    try {
      brut = await lire(startIndex, PAR_PAGE);
    } catch (cause: unknown) {
      lecture.erreurs.push({
        scope: "membres",
        itemRef: `startIndex=${startIndex}`,
        message: message(cause),
      });
      break;
    }

    const enveloppe = enveloppeSchema.safeParse(brut);
    if (!enveloppe.success) {
      lecture.erreurs.push({
        scope: "membres",
        itemRef: `startIndex=${startIndex}`,
        message: `enveloppe illisible (${enveloppe.error.issues.map((issue) => issue.message).join(", ")})`,
      });
      break;
    }

    pagesLues += 1;

    // Le total est fige sur la premiere enveloppe, mais chaque page reannonce le sien.
    // Un total qui bouge en cours de pagination dit que l'inventaire a change sous nos
    // pieds : sans ce controle, quatre membres ajoutes entre deux requetes feraient
    // conclure `ok` sur un inventaire ampute d'autant, le compte des entrees recues
    // tombant juste face a un total perime.
    if (lecture.total === null) {
      lecture.total = enveloppe.data.totalResults;
    } else if (enveloppe.data.totalResults !== lecture.total) {
      lecture.erreurs.push({
        scope: "membres",
        itemRef: `startIndex=${startIndex}`,
        message: `le total annoncé est passé de ${lecture.total} à ${enveloppe.data.totalResults} en cours de pagination, l'inventaire a changé pendant la lecture`,
      });
    }

    const entrees = enveloppe.data.Resources ?? [];
    if (entrees.length === 0) {
      break;
    }

    const lus = lireChaque(entrees, utilisateurSchema, "membre");

    for (const membre of lus.items) {
      if (vus.has(membre.id)) {
        lecture.erreurs.push({
          scope: "membres",
          itemRef: membre.id,
          message:
            "entrée rendue deux fois, l'inventaire ayant bougé pendant la pagination, et une autre fiche a donc pu être sautée",
        });
        continue;
      }
      vus.add(membre.id);
      lecture.membres.push(membre);
    }

    // Le rang de l'entrée fautive est déjà dans le message que rend `lireChaque` :
    // le recalculer ici ferait pointer le rang de l'erreur, qui ne coïncide avec
    // celui de l'entrée que lorsqu'aucune entrée saine ne les sépare.
    for (const texte of lus.erreurs) {
      lecture.erreurs.push({
        scope: "membre",
        itemRef: `page à partir de ${startIndex}`,
        message: texte,
      });
    }

    lecture.recus += entrees.length;
    startIndex = lecture.recus + 1;

    if (lecture.recus >= lecture.total) {
      break;
    }

    if (page === PAGES_MAX) {
      lecture.erreurs.push({
        scope: "membres",
        message: `pagination anormalement longue, arrêtée après ${PAGES_MAX} pages`,
      });
    }
  }

  lecture.fatale = pagesLues === 0;

  if (!lecture.fatale && lecture.recus === 0) {
    lecture.erreurs.push({
      scope: "membres",
      message:
        "aucune entrée rendue, un inventaire vide ne se distinguant pas d'une panne silencieuse",
    });
  }

  if (!lecture.fatale && lecture.total !== null && lecture.recus !== lecture.total) {
    lecture.erreurs.push({
      scope: "membres",
      message: `inventaire tronqué : ${lecture.recus} entrées reçues pour ${lecture.total} annoncées`,
    });
  }

  return lecture;
}

function adressesDe(membre: UtilisateurScim): readonly string[] {
  const brutes = [membre.userName, ...(membre.emails ?? []).map((courriel) => courriel.value)];
  return [...new Set(brutes.filter((adresse): adresse is string => Boolean(adresse)))];
}

/**
 * Un membre du workspace détient un accès au système entier et à rien de plus précis :
 * aucune ressource n'est émise, le socle rattache l'accès à la ressource réservée qu'il
 * pose lui-même. Les groupes feraient de bonnes ressources, mais retirer quelqu'un du
 * workspace le retire de tous ses groupes : le chemin de révocation ne perd rien.
 */
export function assembler(membres: readonly UtilisateurScim[]): {
  identites: ObservedIdentity[];
  acces: ObservedGrant[];
} {
  const identites = new Map<string, ObservedIdentity>();
  const acces: ObservedGrant[] = [];

  for (const membre of membres) {
    // Un accès par identité et non par entrée : deux entrées portant le même
    // identifiant produiraient sinon deux accès vivants pour un seul siège.
    if (identites.has(membre.id)) {
      continue;
    }

    const retire = membre.active === false;

    identites.set(membre.id, {
      externalId: membre.id,
      idKind: "opaque",
      handle: membre.userName,
      emails: adressesDe(membre),
      ...(retire ? { details: [{ label: "État du compte", value: "retiré du workspace" }] } : {}),
    });

    // Chez Notion, `active: false` n'est pas une suspension mais l'opération de
    // retrait : émettre un accès vivant pour un compte retiré serait affirmer un
    // droit que le fournisseur dit éteint. L'identité, elle, reste rendue, sans quoi
    // le socle la daterait comme disparue alors que Notion la connaît encore.
    if (!retire) {
      acces.push({
        identityExternalId: membre.id,
        role: membre[EXTENSION]?.role ?? ROLE_NON_LU,
      });
    }
  }

  return { identites: [...identites.values()], acces };
}

export async function collecter(lire: LecteurScim): Promise<CollectResult> {
  const lecture = await lireMembres(lire);

  if (lecture.fatale) {
    // Une liste d'erreurs vide ici signifierait qu'on ne sait pas pourquoi on a
    // echoue : le dire vaut mieux qu'un tableau vide sous un type qui promet le
    // contraire.
    const [premiere, ...reste] = lecture.erreurs;
    const erreurs: NonEmptyArray<CollectError> = premiere
      ? [premiere, ...reste]
      : [{ scope: "membres", message: "aucune enveloppe lue, sans erreur rapportée" }];

    return { status: "failed", errors: erreurs };
  }

  const { identites, acces } = assembler(lecture.membres);

  const payload = {
    itemsSeen: identites.length,
    identities: identites,
    resources: [],
    grants: acces,
  };

  const [premiere, ...reste] = lecture.erreurs;

  return premiere
    ? { status: "partial", errors: [premiere, ...reste], ...payload }
    : { status: "ok", ...payload };
}

/**
 * Ce que la collecte ne peut pas voir, et que le diagnostic va chercher.
 *
 * Un champ requis qui disparaît fait écarter les fiches, donc rend un run non `ok` :
 * la collecte s'en charge seule. Ceux-ci sont facultatifs, si bien que leur
 * disparition ne casserait rien et ne se lirait que des mois plus tard, sur une
 * dérive des rattachements que personne ne rapporterait à Notion.
 */
const ATTENDUS: readonly { quoi: string; present: (membre: UtilisateurScim) => boolean }[] = [
  {
    quoi: "une adresse exploitable",
    // Sans elle, plus aucun compte neuf ne se rattache : les anciens restent liés et
    // la file des comptes isolés grossit sans que rien ne dise pourquoi.
    present: (membre) => adressesDe(membre).some((adresse) => adresse.includes("@")),
  },
  {
    quoi: `le rôle d'espace sous ${EXTENSION}`,
    // Une extension renommée est indistinguable d'une extension absente : tout le
    // monde aurait un rôle « non lu » sur une collecte parfaitement verte.
    present: (membre) => membre[EXTENSION]?.role != null,
  },
];

/**
 * Notion ne publie pour SCIM ni schéma, ni journal des changements, ni exemple de
 * réponse : sa seule documentation est une page d'aide. Ce connecteur porte donc un
 * diagnostic, là où un connecteur lisant une API spécifiée pourrait s'en passer et
 * laisser la collecte échouer d'elle-même.
 *
 * Une page suffit : ce qu'on cherche est une disparition de champ, qui frappe tout le
 * monde à la fois, pas une anomalie sur une fiche.
 */
export async function diagnostiquer(lire: LecteurScim): Promise<Diagnosis> {
  const ecart = (texte: string): Diagnosis => ({
    findings: [{ scope: "diagnostic", message: texte }],
  });

  // Une seule page, et non tout l'inventaire : ce qu'on cherche est une disparition
  // de champ, qui frappe tout le monde a la fois. Paginer deux fois le workspace pour
  // la trouver doublerait le cout de chaque collecte sans rien apprendre de plus.
  let brut: unknown;
  try {
    brut = await lire(1, PAR_PAGE);
  } catch (cause: unknown) {
    return ecart(
      `le workspace n'a pas répondu, sa forme ne peut pas être constatée (${message(cause)})`,
    );
  }

  const enveloppe = enveloppeSchema.safeParse(brut);
  if (!enveloppe.success) {
    return ecart("l'enveloppe de la réponse n'a plus la forme attendue");
  }

  const membres = lireChaque(enveloppe.data.Resources ?? [], utilisateurSchema, "membre").items;
  if (membres.length === 0) {
    return ecart("aucun membre lisible, la forme a changé ou le workspace est vide");
  }

  // Qu'aucun membre ne porte le champ, et non qu'un seul lui manque : c'est ce qui
  // distingue une disparition de champ d'un compte incomplet, lequel est déjà le
  // travail de la collecte.
  return {
    findings: ATTENDUS.filter((attendu) => !membres.some(attendu.present)).map((attendu) => ({
      scope: "diagnostic",
      message: `${attendu.quoi} : aucun des ${membres.length} membres lus ne le porte, la forme de la réponse a changé`,
    })),
  };
}

const SCOPE = z.strictObject({});

/**
 * L'étape qu'un accès de profil ouvre sur Notion, et il n'y en a jamais qu'une : être
 * membre du workspace est tout ce qu'il y a à donner, si bien qu'aucune portée n'entre
 * dans cette décision.
 *
 * Manuelle toujours, comme la capacité le déclare, et sans compte à viser : Notion
 * invite sur une adresse et non sur un identifiant rapproché. Le risque est moindre que
 * celui du retrait, et ce n'est pas une contradiction : une porte laissée ouverte après
 * un départ coûte plus qu'un siège de membre ordinaire ouvert de trop, lequel se solde
 * d'un clic sur « déjà présent ».
 */
export function planifierOctroiNotion(sujet: SubjectRef): readonly PlannedStep[] {
  const qui = sujet.kind === "person" ? sujet.username : sujet.key;

  return [
    {
      systemKey: "notion",
      capability: "grant",
      tier: "manual",
      action: "inviter-dans-le-workspace",
      label: `Inviter ${qui} dans le workspace Notion`,
      params: { beneficiaire: qui },
      riskLevel: "medium",
      expectedState: { membre: true },
      idempotencyKey: `notion:grant:${qui}`,
      manual: {
        title: `Inviter ${qui} dans le workspace Notion`,
        runbook: RUNBOOK_OCTROI,
        deeplink: MEMBRES,
        doneWhen: `${qui} figure dans la liste des membres du workspace, invitation non acceptée comprise : Notion l'y affiche dès l'envoi, et l'accès est accordé à ce moment-là.`,
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// Le retrait : ce qu'un départ demande, et ce qui l'exécute
// ---------------------------------------------------------------------------

const ACTION_RETRAIT = "retirer-du-workspace";

/**
 * Le rôle d'un membre dont SCIM ne rend pas l'extension. Ne pas savoir n'autorise pas à
 * retirer : hors des rôles ordinaires, son retrait reste à la main.
 */
const ROLE_NON_LU = "non lu";

/** Les rôles qui se retirent seuls. Un propriétaire ou un administrateur reste à la main. */
const ROLES_ORDINAIRES: readonly string[] = ["member", "restricted_member"];

/** Du plus élevé au plus bas. Un rôle hors de la liste passe avant tous, et reste à la main. */
const RANG_DES_ROLES: readonly string[] = [
  "owner",
  "membership_admin",
  "member",
  "restricted_member",
];

const LIBELLE_DES_ROLES: Readonly<Record<string, string>> = {
  owner: "Propriétaire",
  membership_admin: "Administrateur des membres",
  member: "Membre",
  restricted_member: "Membre restreint",
  [ROLE_NON_LU]: "Rôle non lu",
};

function plusEleve(a: string, b: string): boolean {
  const ra = RANG_DES_ROLES.indexOf(a);
  const rb = RANG_DES_ROLES.indexOf(b);
  // Deux rôles hors de la liste se départagent par leur nom : le premier lu ne doit pas
  // décider, l'ordre de lecture n'étant fixé par rien.
  return ra < rb || (ra === rb && a < b);
}

const REFUS_SIMULATION =
  "ACTIONS_ENABLED n'autorise aucune écriture. Une exécution a été demandée en simulation, et aucun appel n'est parti.";

type Personne = Extract<SubjectRef, { kind: "person" }>;

/**
 * L'étape qu'un départ demande sur Notion, décidée sans rien lire.
 *
 * Le retrait part seul pour un membre ordinaire dont le compte SCIM est relevé. Il reste
 * à la main pour un propriétaire ou un administrateur du workspace, pour plusieurs comptes
 * de la même personne, que la clé de l'étape ne distingue pas, et quand le jeton manque.
 */
export function planifierRetraitNotion(
  sujet: Personne,
  ecriturePossible: boolean,
): readonly PlannedStep[] {
  const { username } = sujet;
  const parCompte = new Map<string, ObservedAccess>();
  for (const un of sujet.acces ?? []) {
    // Un passage partiel ne date aucun accès disparu : après un changement de rôle, le même
    // compte peut garder l'ancien vivant à côté du nouveau, et le plus élevé décide.
    const connu = parCompte.get(un.identityExternalId);
    if (!connu || plusEleve(un.role, connu.role)) {
      parCompte.set(un.identityExternalId, un);
    }
  }
  const sieges = [...parCompte.values()];
  const siege = sieges.length === 1 ? sieges[0] : undefined;
  const comptes = sieges.map(
    ({ identityHandle, identityExternalId }) => identityHandle ?? identityExternalId,
  );

  const raison =
    sieges.length > 1
      ? ` Plusieurs comptes de la personne siègent dans le workspace (${comptes.join(", ")}). Chacun se retire à la main.`
      : siege === undefined
        ? ""
        : !ROLES_ORDINAIRES.includes(siege.role)
          ? ` Le rôle ${siege.role} se retire à la main.`
          : !ecriturePossible
            ? ` Aucune voie automatique n'est praticable, il manque : ${CREDENTIAL}.`
            : null;
  const auto = raison === null;
  const compte = siege?.identityHandle ?? null;

  return [
    {
      systemKey: "notion",
      capability: "revoke",
      tier: auto ? "auto" : "manual",
      action: ACTION_RETRAIT,
      label: `Retirer ${username}${sieges.length > 1 ? ` (comptes ${comptes.join(", ")})` : compte === null ? "" : ` (compte ${compte})`} du workspace Notion`,
      // Le compte relevé reste au libellé, hors de l'empreinte : un changement d'adresse vu
      // par la collecte suivante ferait sinon refuser tout le plan confirmé, alors que
      // l'exécution vise l'identifiant.
      params: {
        username,
        identifiant: siege?.identityExternalId ?? null,
        role: siege?.role ?? null,
      },
      riskLevel: "high",
      expectedState: { membre: false },
      idempotencyKey: `notion:revoke:${username}`,
      ...(auto
        ? {}
        : {
            manual: {
              title: `Retirer ${username} du workspace Notion`,
              runbook: `${RUNBOOK}${raison}`,
              deeplink: MEMBRES,
              doneWhen:
                comptes.length === 0
                  ? `Aucun compte au nom de ${username} n'apparaît plus dans la liste des membres du workspace. Le compte peut y porter une adresse personnelle plutôt que son adresse beta.gouv. Chercher aussi sur le nom affiché.`
                  : `${comptes.join(", ")} ${comptes.length > 1 ? "n'apparaissent" : "n'apparaît"} plus dans la liste des membres du workspace.`,
            },
          }),
    },
  ];
}

interface CibleDeRetrait {
  identifiant: string;
  role: string;
}

function cibleDeRetrait(step: PlannedStep): CibleDeRetrait | null {
  if (step.action !== ACTION_RETRAIT) {
    return null;
  }
  const { identifiant, role } = step.params;
  if (typeof identifiant !== "string" || identifiant.length === 0) {
    return null;
  }
  if (typeof role !== "string" || role.length === 0) {
    return null;
  }
  return { identifiant, role };
}

export interface ReponseScim {
  statut: number;
  corps: unknown;
}

export type SondeScim = (identifiant: string) => Promise<ReponseScim>;

export type SuppressionScim = (identifiant: string) => Promise<ReponseScim>;

function membreLu(corps: unknown): { actif: boolean | null; role: string | null } {
  const lu = utilisateurSchema.safeParse(corps);
  if (!lu.success) {
    return { actif: null, role: null };
  }
  // Comme la collecte : un rôle absent se dit non lu, et ne vaut jamais un membre ordinaire.
  return { actif: lu.data.active ?? null, role: lu.data[EXTENSION]?.role ?? ROLE_NON_LU };
}

/**
 * Le précheck d'un retrait, qui est une lecture et rien d'autre.
 *
 * Chez Notion, `active: false` est le retrait lui-même : un membre ainsi rendu est déjà
 * parti. Un rôle qui a changé depuis le plan vaut écart : un membre promu propriétaire
 * entre la confirmation et l'exécution ne se retire pas sans qu'un humain le revoie.
 */
export async function constaterRetrait(
  sonder: SondeScim,
  step: PlannedStep,
): Promise<PrecheckResult> {
  const cible = cibleDeRetrait(step);
  if (!cible) {
    return { state: "READY" };
  }

  const { statut, corps } = await sonder(cible.identifiant);
  if (statut === 404) {
    return { state: "ALREADY_ABSENT" };
  }
  if (statut !== 200) {
    throw new Error(`${statut} : le membre n'a pas pu être relu, rien n'est décidé dessus`);
  }

  const lu = membreLu(corps);
  if (lu.actif === false) {
    return { state: "ALREADY_ABSENT" };
  }
  // Comme la collecte : seul `active: false` dit le membre parti, un champ absent le laisse
  // présent.
  if (lu.role === cible.role) {
    return { state: "READY" };
  }
  return { state: "STALE", expected: { actif: true, role: cible.role }, actual: lu };
}

/** Les statuts dont la cause peut disparaître d'elle-même, et eux seuls. */
function reprenable(statut: number): boolean {
  return statut === 408 || statut === 429 || statut >= 500;
}

/** Ce qu'une suppression devient. Déjà absent est un succès, et le cas nominal. */
export function interpreterRetraitNotion(statut: number): StepOutcome {
  if (statut === 404) {
    return { state: "ALREADY_ABSENT" };
  }
  if (statut < 200 || statut >= 300) {
    return {
      state: "FAILED",
      error: `Notion a répondu ${statut}`,
      retryable: reprenable(statut),
    };
  }
  return {
    state: "SUCCEEDED",
    evidence: "Retiré du workspace, et déconnecté de toutes ses sessions.",
  };
}

/**
 * Le retrait écrit, et les refus qui le précèdent : simulation, credential, étape. Un rôle
 * qui ne se retire pas seul est refusé ici aussi, l'étape qui le vise étant manuelle.
 */
export async function executerRetrait(
  supprimer: SuppressionScim,
  ecriturePossible: boolean,
  step: PlannedStep,
  ctx: RunContext,
): Promise<StepOutcome> {
  if (ctx.dryRun) {
    throw new Error(REFUS_SIMULATION);
  }
  if (!ecriturePossible) {
    return {
      state: "FAILED",
      error: `${CREDENTIAL} n'est pas configuré, aucune écriture n'est possible sur les membres du workspace. L'étape est à faire à la main. ${RUNBOOK}`,
      retryable: false,
    };
  }

  const cible = cibleDeRetrait(step);
  if (!cible || !ROLES_ORDINAIRES.includes(cible.role)) {
    return {
      state: "FAILED",
      error: `Cette étape ne vise pas un membre ordinaire désigné par son compte. Elle est à faire à la main. ${RUNBOOK}`,
      retryable: false,
    };
  }

  let reponse: ReponseScim;
  try {
    reponse = await supprimer(cible.identifiant);
  } catch (cause: unknown) {
    // Une panne ne dit rien de l'écriture : la reprise repassera par le précheck.
    return { state: "FAILED", error: message(cause), retryable: true };
  }
  return interpreterRetraitNotion(reponse.statut);
}

async function appelerScim(methode: "GET" | "DELETE", identifiant: string): Promise<ReponseScim> {
  const jeton = env.NOTION_SCIM_TOKEN;
  if (!jeton) {
    throw new Error("aucun jeton SCIM configuré");
  }
  const reponse = await fetch(`${HOTE}/Users/${encodeURIComponent(identifiant)}`, {
    method: methode,
    headers: { authorization: `Bearer ${jeton}`, accept: "application/scim+json" },
    signal: AbortSignal.timeout(DELAI_MS),
  });
  const texte = await reponse.text().catch(() => "");
  let corps: unknown;
  try {
    corps = texte.length > 0 ? JSON.parse(texte) : undefined;
  } catch {
    corps = undefined;
  }
  return { statut: reponse.status, corps };
}

const sonderMembre: SondeScim = (identifiant) => appelerScim("GET", identifiant);

const supprimerMembre: SuppressionScim = (identifiant) => appelerScim("DELETE", identifiant);

export const CONTRAT_NOTION: ConnectorContract = {
  key: "notion",
  label: "Notion",
  criticality: "high",
  runbook: RUNBOOK,
  /**
   * Le nom d'usage d'un membre Notion, qui est souvent l'adresse par laquelle le
   * workspace l'a invite, et parfois un nom saisi a la main. Les deux se reduisent, mais
   * pas de la meme facon : un nom garde ses mots, une adresse perd son extension.
   */
  accountSlug: ({ handle }) => (handle.includes("@") ? fragmentDAdresse(handle) : enKebab(handle)),
  libelleDuRole: nommerLesRoles(LIBELLE_DES_ROLES),
  credentials: [
    {
      id: CREDENTIAL,
      source: "env",
      scopeNote:
        "Jeton SCIM du workspace, sans aucun système de portée, généré par un compte de service propriétaire de l'organisation. Il permet de retirer un membre et de le déconnecter de toutes ses sessions.",
      // Notion révoque un jeton SCIM au départ de qui l'a créé comme à son simple
      // changement de rôle : porté par un compte de service, il ne dépend d'aucune
      // personne. Tout propriétaire du workspace peut encore le retirer.
      nominative: false,
    },
  ],
  capabilities: {
    list: [{ requires: [CREDENTIAL], tier: "auto", runbook: RUNBOOK_LECTURE }],
    // Seul le retrait est passé en automatique. Un membre créé par SCIM occupe un siège
    // du workspace, et l'octroi reste un geste qu'un humain fait.
    grant: [{ requires: [], tier: "manual", runbook: RUNBOOK_OCTROI }],
    revoke: [
      { requires: [CREDENTIAL], tier: "auto", runbook: RUNBOOK },
      { requires: [], tier: "manual", runbook: RUNBOOK },
    ],
  },
  // Un membre l'est du workspace entier : un octroi Notion n'a pas de portée à
  // décrire. Strict quand même, comme l'exige le contrat : sans clé attendue, c'est
  // la seule chose que ce schéma ait encore à dire.
  scopeSchema: SCOPE,
};

export const notion: Connector = {
  contract: CONTRAT_NOTION,

  probe: () =>
    Promise.resolve([
      {
        id: CREDENTIAL,
        available: Boolean(env.NOTION_SCIM_TOKEN),
        ...(env.NOTION_SCIM_TOKEN
          ? {}
          : { unavailableReason: "NOTION_SCIM_TOKEN absent de l'environnement" }),
        checkedAt: new Date(),
      },
    ]),

  diagnose: (): Promise<Diagnosis> => diagnostiquer(lireTout),

  list: (): Promise<CollectResult> => collecter(lireTout),

  plan: (intent) => {
    if (intent.subject.kind !== "person") {
      return Promise.resolve([]);
    }

    // Même règle que sur les autres systèmes : un octroi ne sort que sous un scope
    // validé, et le scope vient du profil. Sans lui, aucune étape, faute de quoi le
    // même octroi sortirait sous deux clés que le dédoublonnage ne rapprocherait pas.
    if (intent.kind === "grant") {
      const lu = SCOPE.safeParse(intent.scope);

      return Promise.resolve(lu.success ? planifierOctroiNotion(intent.subject) : []);
    }

    return Promise.resolve(planifierRetraitNotion(intent.subject, Boolean(env.NOTION_SCIM_TOKEN)));
  },

  planifierOctroi: (_scope, sujet) => planifierOctroiNotion(sujet),

  // Sans jeton, aucune lecture n'est possible, et l'étape est manuelle : la main décidera.
  precheck: (step) =>
    env.NOTION_SCIM_TOKEN
      ? constaterRetrait(sonderMembre, step)
      : Promise.resolve({ state: "READY" as const }),

  execute: (step, ctx) =>
    executerRetrait(supprimerMembre, Boolean(env.NOTION_SCIM_TOKEN), step, ctx),
};
