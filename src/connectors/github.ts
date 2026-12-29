import { z } from "zod";
import { enKebab, fragmentDAdresse } from "@/core/compte-de-service";
import {
  type CollectError,
  type CollectResult,
  type Connector,
  type ConnectorContract,
  nommerLesRoles,
  type ObservedAccess,
  type ObservedDetail,
  type ObservedGrant,
  type ObservedIdentity,
  type ObservedReference,
  type ObservedResource,
  type OwnedReference,
  type PlannedStep,
  type PrecheckResult,
  type RiskLevel,
  type RunContext,
  type StepOutcome,
  type SubjectRef,
} from "@/core/connector";
import { dateLongue } from "@/core/date-longue";
import type { ExamenDeScope } from "@/core/octroi";
import { etapeDeReference } from "@/core/reference";
import { env } from "@/lib/env";

/**
 * Les organisations suivies sont déclarées dans la politique : un connecteur GitHub
 * qui vise d'autres organisations est le même connecteur autrement configuré, pas un
 * autre connecteur. Omettre la clé revient exactement à écrire ce défaut.
 *
 * `incubateur-ademe-admin` n'en fait pas partie malgré ce que laissait entendre le
 * catalogue : c'est un compte, pas une organisation, et il figure d'ailleurs parmi
 * les membres de celle-ci.
 *
 * Le `.min(1)` n'est pas décoratif : une liste vide ferait une collecte qui ne lit
 * rien, et un inventaire vide se distingue mal d'un départ collectif.
 */
const CONFIG = z.strictObject({
  organisations: z
    .array(z.string().min(1))
    .min(1, "au moins une organisation, sinon la collecte ne lit rien")
    .default(["incubateur-ademe"])
    .meta({
      description:
        "Organisations GitHub dont les comptes sont relevés. En retirer une fait disparaître les comptes qui n'y sont plus vus, et l'offboarding suivra.",
      examples: [["incubateur-ademe"]],
    }),
});

export type ConfigGithub = z.infer<typeof CONFIG>;

const CREDENTIAL = "github-token";

/**
 * Un second jeton, et non un droit de plus sur le premier : la collecte tourne toutes
 * les nuits sans personne pour la surveiller, elle n'a aucune raison de détenir de
 * quoi écrire.
 */
const CREDENTIAL_ADMIN = "github-token-admin";

const API = "https://api.github.com";

/**
 * `fetch` n'a aucun délai par défaut. Une réponse qui ne vient jamais gèlerait la
 * collecte entière, qui tourne la nuit sans personne pour la relancer, et cette
 * lecture-ci enchaîne une requête par équipe : une seule suffirait à tout bloquer.
 */
const DELAI_MS = 15_000;

const RUNBOOK =
  "Retirer la personne dans Settings > People de l'organisation, puis vérifier qu'elle ne figure plus dans la liste des membres ni dans les invitations en attente.";

const RUNBOOK_TRANSFERT =
  "Dans Settings > Collaborators and teams du dépôt, donner le rôle Admin au repreneur, de préférence une équipe de la startup, puis retirer ce rôle à la personne qui part. Ne pas supprimer le dépôt.";

const RUNBOOK_ARCHIVAGE =
  "Dans Settings > General du dépôt, choisir « Archive this repository ». Ne pas supprimer le dépôt.";

/**
 * Une lecture qui tombe ne devient pas manuelle, elle cesse : ce runbook dit quoi vérifier
 * pour que la collecte reparte, et non comment relever des comptes à la main.
 */
/* Un jeton fine-grained perd une organisation dès qu'elle retire son approbation, sans cesser
   de répondre pour autant : la seconde vérification ne double pas la première. */
const RUNBOOK_LECTURE =
  "Vérifier que le jeton de lecture n'a pas expiré, qu'il couvre les organisations déclarées et tous leurs dépôts avec Metadata en lecture, et que son compte en est toujours propriétaire. La collecte se relance par « pnpm sync ».";

const RUNBOOK_OCTROI_EQUIPE =
  "Ajouter la personne depuis l'onglet Members de l'équipe, avec le rôle Member. Quelqu'un qui n'est pas encore dans l'organisation reçoit une invitation, et rejoint l'équipe en l'acceptant.";

/* GitHub compte parmi les membres d'une équipe ceux de ses équipes enfants. */
const RUNBOOK_RETRAIT_EQUIPE =
  "Retirer la personne depuis l'onglet Members de l'équipe, et de ses équipes enfants si elle y figure. Elle reste membre de l'organisation.";

const RUNBOOK_OCTROI =
  "Inviter la personne dans Settings > People de l'organisation, avec le rôle demandé. Vérifier ensuite qu'elle figure parmi les membres avec ce rôle, ou parmi les invitations en attente, qui valent accès accordé.";

/**
 * Strict : dans un profil écrit à la main, une clé inconnue est une faute de frappe, et
 * une faute de frappe ignorée en silence donne un octroi qui ne fait pas ce que son
 * auteur croit avoir écrit.
 *
 * L'organisation reste une chaîne libre plutôt qu'une énumération : les organisations
 * suivies sont déclarées dans la politique, donc inconnues à la compilation. Qu'une
 * valeur figure bien parmi elles se vérifie contre la configuration résolue, ailleurs :
 * ce schéma est statique et déclaratif, il ne connaît aucune configuration.
 */
const SCOPE = z.strictObject({
  organisation: z
    .string()
    .min(1)
    .meta({
      description:
        "Organisation GitHub visée par l'octroi. Elle doit figurer parmi celles déclarées sous connectors.github.organisations.",
      examples: ["incubateur-ademe"],
    }),
  role: z.enum(["member", "admin"]).meta({
    description:
      "Rôle dans l'organisation. « admin » porte sur l'organisation entière, ses dépôts et ses membres compris. Avec une équipe, seul « member » est accepté.",
    examples: ["member"],
  }),
  equipe: z
    .string()
    .regex(/^[a-z0-9_-]+$/u)
    .optional()
    .meta({
      description:
        "Équipe à rejoindre, par l'identifiant court que porte son adresse sur GitHub. Sans équipe, l'octroi porte sur l'organisation.",
      examples: ["developpeurs"],
    }),
});

export type ScopeGithub = z.infer<typeof SCOPE>;

/**
 * Un membre ordinaire d'une organisation n'ouvre pas ce qu'ouvre son administration,
 * qui porte sur l'organisation entière, ses dépôts et ses membres.
 *
 * Écrit une fois : c'est ce risque qui fait exiger une échéance à la construction du
 * plan, et c'est lui que l'étape porte ensuite. Deux expressions de la même règle
 * finiraient par diverger, et un accès élevé se retrouverait sans terme.
 */
function risqueDuRole(role: ScopeGithub["role"]): RiskLevel {
  return role === "admin" ? "high" : "medium";
}

/**
 * Ce que `SCOPE` ne peut pas dire de lui-même : les organisations suivies sont
 * déclarées dans la politique, donc inconnues à la compilation, et le schéma reste
 * statique pour que `z.toJSONSchema` le rende. L'appartenance se vérifie donc ici,
 * contre la configuration résolue, et le connecteur est le seul à savoir lequel de ses
 * champs de scope en dépend.
 *
 * Le scope arrive tel que `SCOPE` l'a rendu et jamais autrement : c'est le contrat de
 * `examinerScope`, qui n'est appelé qu'après validation.
 */
export function examinerScopeGithub(
  organisations: readonly string[],
): (scope: unknown) => ExamenDeScope {
  return (scope) => {
    const { organisation, role, equipe } = scope as ScopeGithub;
    const refus = organisations.includes(organisation)
      ? []
      : [
          `scope.organisation : « ${organisation} » ne figure pas parmi les organisations déclarées sous connectors.github.organisations (${organisations.join(", ")}).`,
        ];

    if (equipe !== undefined) {
      return {
        refus:
          role === "member"
            ? refus
            : [
                ...refus,
                `scope.role : une équipe se rejoint avec le rôle « member ». Retirez l'équipe pour donner le rôle « ${role} » sur l'organisation.`,
              ],
        risque: risqueDuRole(role),
        libelle: `une place dans l'équipe ${equipe} de l'organisation ${organisation}`,
        cible: `equipe:${organisation}#${equipe}`,
      };
    }

    return {
      refus,
      risque: risqueDuRole(role),
      libelle: `le rôle ${role} sur l'organisation ${organisation}`,
      // L'organisation seule : une place d'un rôle et une place d'un autre sont la même
      // place, et un profil qui demanderait les deux en verrait une rester en écart.
      cible: `organisation:${organisation}`,
    };
  };
}

interface MembreApi {
  id: number;
  login: string;
  /** « Bot » pour une application, « User » sinon. */
  type?: string;
}

interface EquipeApi {
  id: number;
  name: string;
  slug: string;
}

interface DepotApi {
  id: number;
  full_name: string;
  html_url: string;
  archived: boolean;
}

/** Un collaborateur direct d'un dépôt, hors propriétaires de l'organisation. */
interface CollaborateurApi {
  id: number;
  login: string;
  type?: string;
  role_name?: string;
}

/** Un dépôt vu depuis une équipe, avec le rôle que l'équipe y tient par assignation directe. */
interface DepotDEquipeApi {
  id: number;
  role_name?: string;
}

interface InvitationApi {
  id: number;
  login: string | null;
  email: string | null;
  role: string;
  created_at?: string;
  inviter?: { login: string } | null;
  team_count?: number;
  failed_at?: string | null;
  failed_reason?: string | null;
}

const DATE_FR = dateLongue();

/**
 * Une date que le fournisseur rend mal formée ne coûte pas la collecte entière :
 * `Intl` lève sur une date invalide, et rien n'attrape ici, si bien qu'une seule
 * invitation malformée ferait échouer le système au complet et ne daterait plus rien.
 */
function dateLisible(valeur: string): string | null {
  const date = new Date(valeur);
  return Number.isNaN(date.getTime()) ? null : DATE_FR.format(date);
}

/**
 * La lecture d'une organisation, séparée de son assemblage : ce qui appelle le réseau
 * d'un côté, ce qui décide de l'autre, faute de quoi le coût en requêtes ne s'observe
 * qu'en production.
 */
export type Lecteur = <T>(chemin: string) => Promise<T[]>;

export interface LectureOrganisation {
  membres: { role: "admin" | "member"; membre: MembreApi }[];
  equipes: { equipe: EquipeApi; membres: MembreApi[] }[];
  invitations: InvitationApi[];
  /** Les dépôts dont un compte est administrateur en collaborateur direct. */
  depots: { depot: DepotApi; administrateurs: CollaborateurApi[] }[];
  /** Les dépôts qu'une équipe administre par assignation directe. */
  administresParUneEquipe: Set<number>;
  /**
   * Vrai quand la liste des équipes, les dépôts de chaque équipe, la liste des dépôts et les
   * collaborateurs de chacun ont été lus. Sans l'une d'elles, un destin se déciderait sur une
   * lecture amputée.
   */
  depotsLus: boolean;
  erreurs: CollectError[];
  /** Vrai quand l'organisation n'a rien rendu du tout, donc qu'il n'y a rien à écrire. */
  fatale: boolean;
}

class GithubError extends Error {
  constructor(
    readonly chemin: string,
    message: string,
  ) {
    super(message);
    this.name = "GithubError";
  }
}

/**
 * GitHub pagine à cent par défaut et ne dit pas combien il reste. Demander la page
 * suivante jusqu'à ce qu'elle soit incomplète est le seul moyen de savoir qu'on a
 * tout vu : s'arrêter à la première page ferait passer les absents pour des partis.
 */
async function lireTout<T>(chemin: string): Promise<T[]> {
  const jeton = env.GITHUB_TOKEN;
  if (!jeton) {
    throw new GithubError(chemin, "aucun jeton GitHub configuré");
  }

  const tout: T[] = [];
  const parPage = 100;

  for (let page = 1; page <= 50; page += 1) {
    const separateur = chemin.includes("?") ? "&" : "?";
    const url = `${API}${chemin}${separateur}per_page=${parPage}&page=${page}`;

    let reponse: Response;
    try {
      reponse = await fetch(url, {
        headers: {
          authorization: `Bearer ${jeton}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
        signal: AbortSignal.timeout(DELAI_MS),
      });
    } catch (cause: unknown) {
      throw new GithubError(chemin, cause instanceof Error ? cause.message : String(cause));
    }

    if (!reponse.ok) {
      throw new GithubError(chemin, `${reponse.status} ${reponse.statusText}`);
    }

    const lot = (await reponse.json()) as T[];
    if (!Array.isArray(lot)) {
      throw new GithubError(chemin, "une liste était attendue");
    }

    tout.push(...lot);
    if (lot.length < parPage) {
      return tout;
    }
  }

  // Cinquante pages valent cinq mille comptes : bien au-delà du parc réel, donc le
  // signaler vaut mieux que de rendre un inventaire tronqué pour complet.
  throw new GithubError(chemin, "pagination anormalement longue, collecte interrompue");
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Les membres, les équipes et les invitations d'une organisation.
 *
 * Une équipe illisible n'interrompt pas les autres : elle prive d'un accès, pas de
 * l'inventaire. Des membres ou des invitations illisibles, en revanche, laissent une
 * organisation dont on ne sait plus rien, et conclure à partir de là ferait passer
 * les absents pour des partis.
 */
export async function lireOrganisation(org: string, lire: Lecteur): Promise<LectureOrganisation> {
  const lecture: LectureOrganisation = {
    membres: [],
    equipes: [],
    invitations: [],
    depots: [],
    administresParUneEquipe: new Set(),
    depotsLus: false,
    erreurs: [],
    fatale: false,
  };

  try {
    for (const role of ["admin", "member"] as const) {
      const membres = await lire<MembreApi>(`/orgs/${org}/members?role=${role}`);
      for (const membre of membres) {
        lecture.membres.push({ role, membre });
      }
    }

    // Une invitation en attente est un accès qui n'attend qu'un clic, et elle ne
    // périme jamais d'elle-même : l'ignorer laisserait une porte ouverte que rien ne
    // referme.
    lecture.invitations = await lire<InvitationApi>(`/orgs/${org}/invitations`);
  } catch (cause: unknown) {
    lecture.erreurs.push({ scope: "organisation", itemRef: org, message: message(cause) });
    lecture.fatale = true;
    return lecture;
  }

  // Une séquence pour la liste, une par équipe, jamais une par compte : c'est ce qui
  // garde le coût proportionnel au nombre d'équipes et non à celui des personnes.
  let equipes: EquipeApi[];
  try {
    equipes = await lire<EquipeApi>(`/orgs/${org}/teams`);
  } catch (cause: unknown) {
    lecture.erreurs.push({ scope: "equipes", itemRef: org, message: message(cause) });
    return lecture;
  }

  let depotsDEquipeLus = true;
  for (const equipe of equipes) {
    try {
      const membres = await lire<MembreApi>(`/orgs/${org}/teams/${equipe.slug}/members`);
      lecture.equipes.push({ equipe, membres });
    } catch (cause: unknown) {
      lecture.erreurs.push({
        scope: "equipe",
        itemRef: `${org}/${equipe.slug}`,
        message: message(cause),
      });
    }

    try {
      const depots = await lire<DepotDEquipeApi>(`/orgs/${org}/teams/${equipe.slug}/repos`);
      for (const depot of depots) {
        if (depot.role_name === "admin") {
          lecture.administresParUneEquipe.add(depot.id);
        }
      }
    } catch (cause: unknown) {
      depotsDEquipeLus = false;
      lecture.erreurs.push({
        scope: "depots",
        itemRef: `${org}/${equipe.slug}`,
        message: message(cause),
      });
    }
  }

  if (!depotsDEquipeLus) {
    return lecture;
  }

  // Une liste par dépôt, et non par compte : la propriété individuelle se lit sur les
  // collaborateurs directs, qu'aucune autre route ne rend.
  let depots: DepotApi[];
  try {
    depots = await lire<DepotApi>(`/orgs/${org}/repos`);
  } catch (cause: unknown) {
    lecture.erreurs.push({ scope: "depots", itemRef: org, message: message(cause) });
    return lecture;
  }

  // Le premier refus arrête la lecture : il vient presque toujours d'un jeton qui ne couvre
  // pas les dépôts, et continuer coûterait un appel et une erreur identique par dépôt.
  for (const depot of depots) {
    try {
      const collaborateurs = await lire<CollaborateurApi>(
        `/repos/${depot.full_name}/collaborators?affiliation=direct`,
      );
      const administrateurs = collaborateurs.filter(
        (collaborateur) => collaborateur.role_name === "admin" && collaborateur.type !== "Bot",
      );
      if (administrateurs.length > 0) {
        lecture.depots.push({ depot, administrateurs });
      }
    } catch (cause: unknown) {
      lecture.erreurs.push({ scope: "depot", itemRef: depot.full_name, message: message(cause) });
      return lecture;
    }
  }

  lecture.depotsLus = true;
  return lecture;
}

/**
 * Ce qu'un compte porte et qu'aucun accès ne dit. Le rôle dans l'organisation n'y
 * entre pas, l'accès le porte déjà, et `site_admin` désigne le personnel de GitHub et
 * non un propriétaire d'organisation.
 */
function detailsDuMembre(membre: MembreApi): readonly ObservedDetail[] | undefined {
  // Un compte d'utilisateur ne porte rien : une métadonnée qui vaudrait « utilisateur »
  // sur chaque ligne cesserait d'être lue dès la deuxième.
  return membre.type === "Bot" ? [{ label: "Type de compte", value: "robot" }] : undefined;
}

/**
 * Les circonstances d'une invitation, que son accès ne dit pas : quand, par qui, vers
 * combien d'équipes, et si elle a échoué.
 */
function detailsDeLInvitation(invitation: InvitationApi): readonly ObservedDetail[] {
  const details: ObservedDetail[] = [];

  const creee = invitation.created_at ? dateLisible(invitation.created_at) : null;
  if (creee) {
    details.push({ label: "Invitée le", value: creee });
  }
  if (invitation.inviter?.login) {
    details.push({ label: "Invitée par", value: invitation.inviter.login });
  }
  if (invitation.team_count) {
    details.push({ label: "Équipes visées", value: String(invitation.team_count) });
  }
  if (invitation.failed_at) {
    const echec = invitation.failed_reason || dateLisible(invitation.failed_at);
    details.push({ label: "Invitation en échec", value: echec || "raison inconnue" });
  }

  return details;
}

/**
 * Ce qui est un accès reste un accès : une équipe est une ressource, y appartenir est
 * un accès, et le socle sait déjà les rapprocher, les faire disparaître et les
 * afficher. Les ranger en métadonnées en ferait une donnée que rien ne réconcilie.
 */
export function assemblerOrganisation(
  org: string,
  lecture: LectureOrganisation,
): {
  identites: ObservedIdentity[];
  ressources: ObservedResource[];
  acces: ObservedGrant[];
  references: ObservedReference[];
} {
  const identites = new Map<string, ObservedIdentity>();
  const acces: ObservedGrant[] = [];
  const ressources: ObservedResource[] = [
    { externalId: org, label: `Organisation ${org}`, url: `https://github.com/${org}` },
  ];

  for (const { role, membre } of lecture.membres) {
    const externalId = String(membre.id);
    const details = detailsDuMembre(membre);

    identites.set(externalId, {
      externalId,
      idKind: "opaque",
      handle: membre.login,
      ...(details ? { details } : {}),
    });
    acces.push({ identityExternalId: externalId, resourceExternalId: org, role });
  }

  for (const { equipe, membres } of lecture.equipes) {
    // Sur l'identifiant et non sur le slug : renommer une équipe change son slug,
    // donc la clé, donc l'identité de la ressource, et tous les accès qu'elle portait
    // se feraient dater disparus sans que personne n'ait rien perdu. Le dièse écarte
    // toute collision avec la clé de l'organisation comme avec la ressource
    // synthétique du socle.
    const cle = `${org}#${equipe.id}`;
    ressources.push({
      externalId: cle,
      label: `Équipe ${equipe.name}`,
      url: `https://github.com/orgs/${org}/teams/${equipe.slug}`,
      parentExternalId: org,
    });

    for (const membre of membres) {
      const externalId = String(membre.id);

      // Un membre d'équipe absent des membres de l'organisation n'est pas une
      // contradiction du fournisseur : c'est quelqu'un ajouté entre deux appels
      // successifs. L'adopter coûte moins qu'un écart signalé pour une course de
      // quelques secondes.
      if (!identites.has(externalId)) {
        const details = detailsDuMembre(membre);
        identites.set(externalId, {
          externalId,
          idKind: "opaque",
          handle: membre.login,
          ...(details ? { details } : {}),
        });
      }

      acces.push({ identityExternalId: externalId, resourceExternalId: cle, role: "member" });
    }
  }

  // Un dépôt n'est un objet possédé que par un administrateur en collaborateur direct : le
  // créateur ne compte pas, et l'écriture, la maintenance ou la lecture restent des accès.
  // Gardé s'il est archivé ou qu'une équipe l'administre, transféré sinon, jamais archivé,
  // geste public sur le dépôt.
  // Un propriétaire de l'organisation est admin de chaque dépôt, et `role_name` rend le rôle
  // le plus haut toutes sources confondues : son rôle direct ne se lit pas, et il ne
  // possède rien en propre.
  const proprietaires = new Set(
    lecture.membres.filter(({ role }) => role === "admin").map(({ membre }) => String(membre.id)),
  );
  const references: ObservedReference[] = [];
  for (const { depot, administrateurs: tous } of lecture.depots) {
    const administrateurs = tous.filter(({ id }) => !proprietaires.has(String(id)));
    if (administrateurs.length === 0) {
      continue;
    }
    // Sur l'identifiant, pour qu'un renommage ne change pas l'identité de la ressource.
    const cle = `${org}/${depot.id}`;
    ressources.push({
      externalId: cle,
      label: `Dépôt ${depot.full_name}`,
      url: depot.html_url,
      parentExternalId: org,
    });
    const fate =
      depot.archived || lecture.administresParUneEquipe.has(depot.id) ? "keep" : "transfer";

    for (const administrateur of administrateurs) {
      const externalId = String(administrateur.id);
      // Un collaborateur externe, absent des membres : sans son compte, son dépôt irait aux
      // orphelins alors que son auteur est connu.
      if (!identites.has(externalId)) {
        identites.set(externalId, { externalId, idKind: "opaque", handle: administrateur.login });
      }
      references.push({ resourceExternalId: cle, ownerIdentityExternalId: externalId, fate });
    }
  }

  for (const invitation of lecture.invitations) {
    const externalId = invitation.login
      ? `invite-${invitation.id}`
      : `email:${invitation.email ?? invitation.id}`;
    const details = detailsDeLInvitation(invitation);

    identites.set(externalId, {
      externalId,
      idKind: invitation.login ? "opaque" : "email",
      handle: invitation.login ?? invitation.email ?? `invitation ${invitation.id}`,
      ...(invitation.email ? { emails: [invitation.email] } : {}),
      ...(details.length > 0 ? { details } : {}),
    });

    acces.push({
      identityExternalId: externalId,
      resourceExternalId: org,
      role: `invite:${invitation.role}`,
    });
  }

  return { identites: [...identites.values()], ressources, acces, references };
}

/**
 * Le statut se lit sur ce qui a été rendu, jamais sur un décompte d'erreurs.
 *
 * Il comptait les organisations en erreur et les comparait à leur nombre : sur une
 * seule organisation, la moindre équipe illisible aurait suffi à déclarer la collecte
 * en échec, donc à ne rien écrire et à ne rien faire disparaître. Ce qui décide est
 * qu'il reste quelque chose à écrire.
 */
export async function collecter(
  lire: Lecteur,
  organisations: readonly string[],
): Promise<CollectResult> {
  const identites = new Map<string, ObservedIdentity>();
  const ressources: ObservedResource[] = [];
  const acces: ObservedGrant[] = [];
  const references: ObservedReference[] = [];
  const erreurs: CollectError[] = [];
  let rendues = 0;
  let depotsLus = true;

  for (const org of organisations) {
    const lecture = await lireOrganisation(org, lire);
    erreurs.push(...lecture.erreurs);
    depotsLus &&= lecture.depotsLus;

    if (lecture.fatale) {
      continue;
    }

    rendues += 1;
    const assemblee = assemblerOrganisation(org, lecture);
    for (const identite of assemblee.identites) {
      identites.set(identite.externalId, identite);
    }
    ressources.push(...assemblee.ressources);
    acces.push(...assemblee.acces);
    references.push(...assemblee.references);
  }

  if (rendues === 0) {
    return { status: "failed", errors: [erreurs[0] as CollectError, ...erreurs.slice(1)] };
  }

  // Rendus seulement quand toutes les listes ont été lues, dans chaque organisation : un
  // champ partiel ferait dater comme disparus les objets d'une liste tombée.
  const payload = {
    itemsSeen: identites.size,
    identities: [...identites.values()],
    resources: ressources,
    grants: acces,
    ...(depotsLus ? { references } : {}),
  };

  return erreurs.length === 0
    ? { status: "ok", ...payload }
    : { status: "partial", errors: [erreurs[0] as CollectError, ...erreurs.slice(1)], ...payload };
}

// ---------------------------------------------------------------------------
// L'octroi : ce qu'une arrivée demande, et ce qui l'exécute
// ---------------------------------------------------------------------------

const ACTION_OCTROI = "inviter-dans-l-organisation";
const ACTION_OCTROI_EQUIPE = "ajouter-a-l-equipe";

function rolesReleves(role: string): string[] {
  return [role, `invite:${role === "member" ? "direct_member" : role}`];
}

function adresseDeLEquipe(organisation: string, equipe: string): string {
  return `https://github.com/orgs/${organisation}/teams/${equipe}`;
}

/**
 * La fenêtre pendant laquelle un octroi se défait sans dommage, déclarée une fois et
 * portée à la fois par la capacité et par l'étape : c'est elle qui décide de l'ordre
 * d'exécution, et deux valeurs qui divergeraient feraient exécuter en premier ce qu'on
 * croit le plus facile à défaire.
 */
const REVERSIBLE_JOURS = 7;

const REVERSIBLE_MS = REVERSIBLE_JOURS * 24 * 60 * 60_000;

/**
 * Les étapes qu'un accès de profil ouvre sur GitHub, décidées sans rien lire.
 *
 * Une seule étape par accès : un scope nomme une organisation ou une équipe, et un profil
 * qui en vise deux porte deux accès.
 *
 * Deux choses la font dégrader en manuel, et elles ne se confondent pas. Sans jeton
 * d'écriture, aucune voie automatique n'existe, et l'étape doit dire exactement ce que
 * la résolution de capacité dit aux écrans, faute de quoi elle annoncerait un geste
 * que la boucle tenterait pour rien. Sans identifiant GitHub sûr, il n'y a personne à
 * inviter : ce qui manque là est une donnée, le connecteur en répond seul, et une
 * ressemblance n'ouvre jamais un accès sur le compte d'un autre.
 */
export function planifierOctroiGithub(
  scope: ScopeGithub,
  sujet: SubjectRef,
  ecriturePossible: boolean,
): readonly PlannedStep[] {
  const { organisation, role, equipe } = scope;
  const qui = sujet.kind === "person" ? sujet.username : sujet.key;
  const compte = sujet.kind === "person" ? (sujet.handles?.["github"] ?? null) : null;
  const auto = ecriturePossible && compte !== null;

  const pourquoi =
    compte === null
      ? ` Aucun identifiant GitHub sûr n'est connu pour ${qui}. C'est à l'opérateur de désigner le compte.`
      : ` Aucune voie automatique n'est praticable, il manque : ${CREDENTIAL_ADMIN}.`;

  if (equipe !== undefined) {
    return [
      {
        systemKey: "github",
        capability: "grant",
        tier: auto ? "auto" : "manual",
        action: ACTION_OCTROI_EQUIPE,
        label: `Ajouter ${qui}${compte === null ? "" : ` (compte ${compte})`} à l'équipe ${equipe} de l'organisation ${organisation}`,
        params: { organisation, equipe, role, beneficiaire: qui, compte },
        riskLevel: risqueDuRole(role),
        expectedState: { membre: true, role },
        idempotencyKey: `github:${organisation}#${equipe}:grant:${qui}`,
        ...(auto
          ? { reversibleForDays: REVERSIBLE_JOURS }
          : {
              manual: {
                title: `Ajouter ${qui} à l'équipe ${equipe} de ${organisation}`,
                runbook: `${RUNBOOK_OCTROI_EQUIPE}${pourquoi}`,
                deeplink: adresseDeLEquipe(organisation, equipe),
                doneWhen: `${qui} figure parmi les membres de l'équipe ${equipe}, ou une invitation en attente de l'organisation inclut cette équipe.`,
              },
            }),
      },
    ];
  }

  return [
    {
      systemKey: "github",
      capability: "grant",
      tier: auto ? "auto" : "manual",
      action: ACTION_OCTROI,
      label: `Inviter ${qui}${compte === null ? "" : ` (compte ${compte})`} dans l'organisation ${organisation} avec le rôle ${role}`,
      params: { organisation, role, beneficiaire: qui, compte },
      riskLevel: risqueDuRole(role),
      expectedState: { membre: true, role },
      // Sur l'identifiant beta.gouv et non sur le compte GitHub : c'est le pivot
      // d'identité, et une clé qui suivrait le compte ferait perdre de vue le geste le
      // jour où le compte se découvre entre la confirmation et l'exécution. Le compte
      // visé, lui, est dans les paramètres, donc dans l'empreinte : s'il change, le
      // plan confirmé ne décrit plus ce qui a été approuvé, et c'est exact.
      idempotencyKey: `github:${organisation}:grant:${qui}:${role}`,
      ...(auto ? { reversibleForDays: REVERSIBLE_JOURS } : {}),
      ...(auto
        ? {}
        : {
            manual: {
              title: `Inviter ${qui} dans ${organisation} avec le rôle ${role}`,
              runbook: `${RUNBOOK_OCTROI}${pourquoi}`,
              deeplink: `https://github.com/orgs/${organisation}/people`,
              doneWhen: `${qui} figure parmi les membres de ${organisation} avec le rôle ${role}, ou parmi les invitations en attente de l'organisation. Une invitation en attente est un accès accordé.`,
            },
          }),
    },
  ];
}

interface CibleDOctroi {
  organisation: string;
  equipe?: string;
  compte: string;
  role: string;
}

/**
 * Ce qu'une étape d'octroi vise, relu depuis les paramètres figés à sa construction.
 *
 * Nul dès que l'étape n'est pas un octroi écrit par ce connecteur, ou qu'aucun compte
 * GitHub ne lui a été désigné : le précheck n'a alors rien à constater et l'exécution
 * n'a personne à inviter. Un login ne se déduit jamais de l'identifiant beta.gouv : ce
 * serait exactement la ressemblance sur laquelle ce produit refuse d'agir.
 */
function cibleDOctroi(step: PlannedStep): CibleDOctroi | null {
  if (step.action !== ACTION_OCTROI && step.action !== ACTION_OCTROI_EQUIPE) {
    return null;
  }

  const organisation = step.params["organisation"];
  const compte = step.params["compte"];
  const role = step.params["role"];

  if (typeof organisation !== "string" || organisation.length === 0) {
    return null;
  }
  if (typeof compte !== "string" || compte.length === 0) {
    return null;
  }
  if (typeof role !== "string" || role.length === 0) {
    return null;
  }

  if (step.action === ACTION_OCTROI) {
    return { organisation, compte, role };
  }

  const equipe = step.params["equipe"];
  // Sans l'équipe, le même chemin viserait l'organisation entière.
  return typeof equipe === "string" && equipe.length > 0
    ? { organisation, equipe, compte, role }
    : null;
}

function cheminDAppartenance(cible: {
  organisation: string;
  equipe?: string;
  compte: string;
}): string {
  const equipe = cible.equipe === undefined ? "" : `/teams/${encodeURIComponent(cible.equipe)}`;
  return `/orgs/${encodeURIComponent(cible.organisation)}${equipe}/memberships/${encodeURIComponent(cible.compte)}`;
}

export interface ReponseGithub {
  statut: number;
  corps: unknown;
}

/**
 * Un appel unitaire, séparé de son interprétation pour la même raison que la lecture
 * l'est de l'assemblage : ce qui décide doit se prouver sans réseau.
 */
export type Sonde = (chemin: string) => Promise<ReponseGithub>;

export type Ecriture = (chemin: string, corps: unknown) => Promise<ReponseGithub>;

export type Suppression = (chemin: string) => Promise<ReponseGithub>;

interface Appartenance {
  etat: string | null;
  role: string | null;
}

/**
 * Le vocabulaire des invitations et celui des adhésions ne coïncident pas : ce que
 * l'un appelle « direct_member », l'autre l'appelle « member ». Les tenir pour
 * distincts ferait passer chaque invitation ordinaire pour un écart de rôle.
 */
function roleLu(valeur: unknown): string | null {
  if (typeof valeur !== "string" || valeur.length === 0) {
    return null;
  }
  return valeur === "direct_member" ? "member" : valeur;
}

function appartenanceLue(corps: unknown): Appartenance {
  const objet =
    typeof corps === "object" && corps !== null ? (corps as Record<string, unknown>) : {};
  const etat = objet["state"];

  return {
    etat: typeof etat === "string" && etat.length > 0 ? etat : null,
    role: roleLu(objet["role"]),
  };
}

/** Les deux états sous lesquels GitHub rend un accès accordé, accepté ou non. */
const ETATS_PRESENTS: readonly string[] = ["active", "pending"];

/**
 * Ce que la lecture d'une appartenance dit de l'étape, et rien d'autre : pure, sans
 * horloge ni réseau, parce que c'est la ligne qui arrête l'escalade silencieuse et
 * qu'elle doit se prouver sans rien brancher.
 *
 * Un `PUT` sur une adhésion existante avec un autre rôle ne proteste pas : il change le
 * rôle en place et répond 200. C'est une escalade de privilège que rien ne signalerait,
 * et `STALE` est ce qui l'empêche. Cette ligne ne s'assouplit jamais au motif que
 * l'étape serait idempotente : elle ne l'est pas.
 *
 * Une réponse dont l'état ne se lit pas vaut écart et non absence : ne pas savoir
 * n'autorise pas à écrire.
 */
export function interpreterAppartenance(
  statut: number,
  corps: unknown,
  attendu: { role: string | null },
): PrecheckResult {
  // Ni membre, ni invité : il reste quelque chose à faire, et c'est le seul cas où
  // l'écriture est sûre de n'écraser aucun rôle en place.
  if (statut === 404) {
    return { state: "READY" };
  }

  if (statut !== 200) {
    throw new GithubError(
      "memberships",
      `${statut} : l'appartenance n'a pas pu être constatée, rien n'est décidé dessus`,
    );
  }

  const lue = appartenanceLue(corps);

  if (
    lue.etat !== null &&
    ETATS_PRESENTS.includes(lue.etat) &&
    (attendu.role === null || lue.role === attendu.role)
  ) {
    return { state: "ALREADY_PRESENT" };
  }

  return {
    state: "STALE",
    expected: { etat: "active ou pending", role: attendu.role },
    actual: { etat: lue.etat, role: lue.role },
  };
}

/**
 * Le précheck, qui est une lecture et rien d'autre.
 *
 * Il tourne dans les deux régimes, simulation comprise, et jusque sur une étape
 * manuelle : éviter d'envoyer un humain faire ce qui est déjà fait en est le meilleur
 * usage.
 */
export async function constaterAppartenance(
  sonder: Sonde,
  step: PlannedStep,
): Promise<PrecheckResult> {
  const cible = cibleDOctroi(step);

  // Rien à constater n'est pas un échec : l'étape reste ce qu'elle était, et la main
  // qui la coche décidera. Lever ici ferait compter un échec à chaque passage sur une
  // étape dont on sait déjà qu'elle est manuelle.
  if (!cible) {
    return { state: "READY" };
  }

  const { statut, corps } = await sonder(cheminDAppartenance(cible));

  // GitHub rend un propriétaire de l'organisation « maintainer » de toutes ses équipes : le
  // rôle lu ne dit rien de la place demandée, et le réécrire rétrograderait un responsable.
  return interpreterAppartenance(statut, corps, {
    role: cible.equipe === undefined ? cible.role : null,
  });
}

function messageDuCorps(corps: unknown): string | null {
  if (typeof corps !== "object" || corps === null) {
    return null;
  }

  const dit = (corps as Record<string, unknown>)["message"];
  return typeof dit === "string" && dit.length > 0 ? dit : null;
}

/** Les statuts dont la cause peut disparaître d'elle-même, et eux seuls. */
function reprenable(statut: number): boolean {
  return statut === 408 || statut === 429 || statut >= 500;
}

/**
 * Ce qu'un octroi écrit devient dans le dossier. Pure, horloge comprise : la fenêtre de
 * réversibilité se compte depuis l'instant du run, qui arrive par paramètre.
 *
 * Un `PUT` sur quelqu'un qui n'est pas membre n'ouvre pas un accès, il envoie une
 * invitation, et l'évidence le dit en toutes lettres : sans quoi le dossier annoncerait
 * un accès ouvert que personne n'a encore accepté.
 */
export function interpreterOctroi(
  statut: number,
  corps: unknown,
  maintenant: Date,
  equipe?: string,
): StepOutcome {
  if (statut < 200 || statut >= 300) {
    const dit = messageDuCorps(corps);

    return {
      state: "FAILED",
      error: `GitHub a répondu ${statut}${dit === null ? "" : ` : ${dit}`}`,
      retryable: reprenable(statut),
    };
  }

  const lue = appartenanceLue(corps);
  const role = lue.role ?? "inconnu";

  const evidence =
    equipe !== undefined && lue.etat === "pending"
      ? `Invitation envoyée. La personne rejoint l'équipe ${equipe} en l'acceptant.`
      : equipe !== undefined && lue.etat === "active"
        ? `Membre de l'équipe ${equipe}.`
        : lue.etat === "pending"
          ? `Invitation envoyée avec le rôle ${role}. Elle reste en attente tant que la personne ne l'a pas acceptée, et c'est déjà un accès accordé.`
          : lue.etat === "active"
            ? `Adhésion active avec le rôle ${role}.`
            : `GitHub a répondu ${statut} sans état lisible. L'écriture a eu lieu, l'état constaté reste à vérifier.`;

  return {
    state: "SUCCEEDED",
    reversibleUntil: new Date(maintenant.getTime() + REVERSIBLE_MS),
    evidence,
  };
}

const REFUS_SIMULATION =
  "ACTIONS_ENABLED n'autorise aucune écriture. Une exécution a été demandée en simulation, et aucun appel n'est parti.";

/**
 * L'octroi écrit, et les trois refus qui le précèdent.
 *
 * La simulation d'abord, avant même de regarder ce que l'étape demande : ce qui ne
 * part pas ne peut pas partir par erreur. Puis le credential, dont l'absence est
 * définitive au sens de la reprise, la même exécution échouant de la même façon. Puis
 * l'étape elle-même : un connecteur qui exécuterait un geste qu'il ne reconnaît pas
 * écrirait au hasard sur un système tiers.
 */
export async function executerOctroi(
  ecrire: Ecriture,
  ecriturePossible: boolean,
  step: PlannedStep,
  ctx: RunContext,
): Promise<StepOutcome> {
  if (ctx.dryRun) {
    throw new Error(REFUS_SIMULATION);
  }

  const runbook = step.action === ACTION_OCTROI_EQUIPE ? RUNBOOK_OCTROI_EQUIPE : RUNBOOK_OCTROI;

  if (!ecriturePossible) {
    return {
      state: "FAILED",
      error: `${CREDENTIAL_ADMIN} n'est pas configuré, aucune écriture n'est possible sur les membres de l'organisation. L'étape est à faire à la main. ${runbook}`,
      retryable: false,
    };
  }

  if (step.action !== ACTION_OCTROI && step.action !== ACTION_OCTROI_EQUIPE) {
    return {
      state: "FAILED",
      error: `Le connecteur GitHub ne sait pas exécuter l'action « ${step.action} », qui ne vient pas de lui. La reprendre telle quelle échouerait de la même façon.`,
      retryable: false,
    };
  }

  const cible = cibleDOctroi(step);

  if (!cible) {
    return {
      state: "FAILED",
      error: `Cette étape ne désigne aucun compte GitHub sûr. C'est à l'opérateur de désigner qui inviter. ${runbook}`,
      retryable: false,
    };
  }

  let reponse: ReponseGithub;
  try {
    reponse = await ecrire(cheminDAppartenance(cible), { role: cible.role });
  } catch (cause: unknown) {
    // Une panne de transport ne dit rien de l'écriture, et surtout pas qu'elle n'a pas
    // eu lieu : la reprise repassera par le précheck, qui constatera.
    return { state: "FAILED", error: message(cause), retryable: true };
  }

  return interpreterOctroi(reponse.statut, reponse.corps, ctx.now, cible.equipe);
}

// ---------------------------------------------------------------------------
// Le retrait : ce qu'un départ demande, et ce qui l'exécute
// ---------------------------------------------------------------------------

const ACTION_RETRAIT = "retirer-de-l-organisation";
const ACTION_RETRAIT_EQUIPE = "retirer-de-l-equipe";

/** L'identifiant d'un compte ou d'une équipe. Une invitation porte le sien, qui n'en désigne aucun. */
const IDENTIFIANT = /^\d+$/u;

type Personne = Extract<SubjectRef, { kind: "person" }>;

/** Le rôle qu'une adhésion ou une invitation donne, dans le vocabulaire des adhésions. */
function roleDuSiege(role: string): string {
  return roleLu(role.startsWith("invite:") ? role.slice("invite:".length) : role) ?? role;
}

/**
 * Les étapes qu'un départ demande sur GitHub, une par organisation où un accès est
 * constaté, décidées sans rien lire.
 *
 * Le retrait part seul pour un membre dont le compte est relevé. Il reste à la main pour un
 * administrateur, comme la propriété d'une application chez Scalingo, et pour une
 * invitation en attente, qu'aucun identifiant de compte ne désigne : son login peut changer
 * de porteur avant l'exécution.
 */
export function planifierRetraitGithub(
  organisations: readonly string[],
  sujet: Personne,
  ecriturePossible: boolean,
): readonly PlannedStep[] {
  const { username } = sujet;
  const acces = sujet.acces ?? [];

  return organisations.flatMap((organisation): PlannedStep[] => {
    const sieges = acces.filter(({ resourceExternalId }) => resourceExternalId === organisation);
    const equipes = acces.filter(({ resourceExternalId }) =>
      resourceExternalId?.startsWith(`${organisation}#`),
    );
    if (sieges.length === 0 && equipes.length === 0) {
      return [];
    }

    // Une étape par organisation et par personne, sous une clé qui ne nomme pas le compte :
    // deux comptes qui y siègent se retirent donc ensemble, à la main, et l'étape les nomme.
    const parCompte = new Map<string, ObservedAccess>();
    for (const un of sieges) {
      // Un passage partiel ne date aucun accès disparu : après une promotion, le même compte
      // peut garder son ancien rôle vivant à côté du nouveau, et le plus élevé décide.
      if (!parCompte.has(un.identityExternalId) || roleDuSiege(un.role) === "admin") {
        parCompte.set(un.identityExternalId, un);
      }
    }
    const vus = [...parCompte.values()];
    const plusieurs = vus.length > 1;
    const siege = plusieurs ? undefined : vus[0];
    const role = siege ? roleDuSiege(siege.role) : null;
    const parAdresse = siege?.identityExternalId.startsWith("email:") ?? false;
    const invitation = siege !== undefined && !IDENTIFIANT.test(siege.identityExternalId);
    const compte = siege && !parAdresse ? (siege.identityHandle ?? null) : null;
    const nom = ({ identityHandle, identityExternalId }: ObservedAccess) =>
      identityHandle ?? identityExternalId;
    const comptes = vus.map(nom);
    const nommes = [...new Set((vus.length > 0 ? vus : equipes).map(nom))];

    const raison = plusieurs
      ? ` Plusieurs comptes de la personne siègent dans l'organisation (${comptes.join(", ")}). Chacun se retire à la main.`
      : role === null
        ? " Seule une appartenance à une équipe est constatée, et l'adhésion se vérifie à la main."
        : role === "admin"
          ? " Un administrateur de l'organisation se retire à la main."
          : role !== "member"
            ? ` Le rôle ${role} se retire à la main.`
            : invitation
              ? " Une invitation en attente s'annule à la main, dans les invitations en attente."
              : !ecriturePossible
                ? ` Aucune voie automatique n'est praticable, il manque : ${CREDENTIAL_ADMIN}.`
                : null;
    const auto = raison === null;

    return [
      {
        systemKey: "github",
        capability: "revoke",
        tier: auto ? "auto" : "manual",
        action: ACTION_RETRAIT,
        label: `Retirer ${username}${plusieurs ? ` (comptes ${comptes.join(", ")})` : compte === null ? "" : ` (compte ${compte})`} de l'organisation ${organisation}`,
        // Le login relevé reste au libellé, hors de l'empreinte : un renommage vu par la
        // collecte suivante ferait sinon refuser tout le plan confirmé, alors que
        // l'exécution relit le login par l'identifiant.
        params: {
          organisation,
          username,
          identifiant: siege?.identityExternalId ?? null,
          role,
        },
        riskLevel: "high",
        expectedState: { membre: false },
        idempotencyKey: `github:${organisation}:revoke:${username}`,
        ...(auto
          ? {}
          : {
              manual: {
                title: `Retirer ${username} de ${organisation}`,
                runbook: `${RUNBOOK}${raison}`,
                deeplink: `https://github.com/orgs/${organisation}/people`,
                doneWhen: `${nommes.join(", ")} ${nommes.length > 1 ? "n'apparaissent" : "n'apparaît"} plus dans les membres de ${organisation}, ni dans les invitations en attente.`,
              },
            }),
      },
    ];
  });
}

/**
 * Les dépôts que la personne qui part administre en collaborateur direct : une étape
 * manuelle par dépôt, transférer ou archiver, jamais supprimer.
 */
export function planifierObjetsGithub(
  references: readonly OwnedReference[],
): readonly PlannedStep[] {
  return references.map((reference) =>
    etapeDeReference("github", reference, {
      designation: `le dépôt ${reference.resourceLabel.replace(/^Dépôt /u, "")}`,
      runbook: reference.fate === "transfer" ? RUNBOOK_TRANSFERT : RUNBOOK_ARCHIVAGE,
      repreneur: "Compte ou équipe GitHub du repreneur",
      feminin: false,
    }),
  );
}

interface CibleDeRetrait {
  organisation: string;
  identifiant: string;
  role: string;
}

function cibleDeRetrait(step: PlannedStep): CibleDeRetrait | null {
  if (step.action !== ACTION_RETRAIT) {
    return null;
  }

  const { organisation, identifiant, role } = step.params;

  if (
    typeof organisation !== "string" ||
    typeof identifiant !== "string" ||
    typeof role !== "string" ||
    [organisation, role].some((valeur) => valeur.length === 0) ||
    !IDENTIFIANT.test(identifiant)
  ) {
    return null;
  }

  return { organisation, identifiant, role };
}

/**
 * Le login du compte visé, relu par son identifiant numérique.
 *
 * Un login se renomme. Lu tel qu'il était à la collecte, un compte renommé depuis passerait
 * pour absent de l'organisation, et l'étape se solderait sur quelqu'un qui en est toujours
 * membre. `null` dit que le compte n'existe plus.
 */
async function loginActuel(sonder: Sonde, cible: { identifiant: string }): Promise<string | null> {
  const { statut, corps } = await sonder(`/user/${cible.identifiant}`);
  if (statut === 404) {
    return null;
  }

  const login =
    statut === 200 && typeof corps === "object" && corps !== null
      ? (corps as Record<string, unknown>)["login"]
      : null;
  if (typeof login !== "string" || login.length === 0) {
    throw new GithubError(
      `/user/${cible.identifiant}`,
      `${statut} : le compte n'a pas pu être relu, rien n'est décidé dessus`,
    );
  }

  return login;
}

/**
 * Le précheck d'un retrait, qui est une lecture et rien d'autre.
 *
 * Un rôle qui a changé depuis le plan vaut écart : un membre promu administrateur entre la
 * confirmation et l'exécution ne se retire pas sans qu'un humain le revoie.
 *
 * Un 404 sur l'adhésion se confirme par le jeton de collecte avant de solder l'étape :
 * GitHub le rend aussi pour une organisation hors du périmètre du jeton d'écriture, et
 * l'étape se solderait sur quelqu'un qui en est toujours membre.
 */
export async function constaterRetrait(
  sonder: Sonde,
  sonderEnLecture: Sonde,
  step: PlannedStep,
): Promise<PrecheckResult> {
  const cible = cibleDeRetrait(step);

  // Une invitation n'a pas de compte à relire : la main qui l'annule décidera.
  if (!cible) {
    return { state: "READY" };
  }

  const login = await loginActuel(sonder, cible);
  if (login === null) {
    return { state: "ALREADY_ABSENT" };
  }

  const { statut, corps } = await sonder(
    cheminDAppartenance({ organisation: cible.organisation, compte: login }),
  );

  if (statut === 404) {
    return absenceConfirmee(sonderEnLecture, cible.organisation, login);
  }
  if (statut !== 200) {
    throw new GithubError(
      "memberships",
      `${statut} : l'appartenance n'a pas pu être constatée, rien n'est décidé dessus`,
    );
  }

  const lue = appartenanceLue(corps);
  if (lue.etat !== null && ETATS_PRESENTS.includes(lue.etat) && lue.role === cible.role) {
    return { state: "READY" };
  }

  return {
    state: "STALE",
    expected: { etat: "active ou pending", role: cible.role },
    actual: { etat: lue.etat, role: lue.role },
  };
}

async function absenceConfirmee(
  sonderEnLecture: Sonde,
  organisation: string,
  login: string,
): Promise<PrecheckResult> {
  const chemin = `/orgs/${encodeURIComponent(organisation)}/members/${encodeURIComponent(login)}`;
  const { statut } = await sonderEnLecture(chemin);
  if (statut === 404) {
    return { state: "ALREADY_ABSENT" };
  }
  throw new GithubError(
    chemin,
    statut === 204
      ? `le jeton de collecte voit ${login} membre de ${organisation}, et ${CREDENTIAL_ADMIN} ne voit pas son adhésion. Vérifiez que ${CREDENTIAL_ADMIN} couvre ${organisation}.`
      : `${statut} : l'absence de ${login} n'a pas pu être confirmée, rien n'est décidé dessus`,
  );
}

/** Ce qu'une suppression d'adhésion devient. Déjà absent est un succès, et le cas nominal. */
export function interpreterRetraitGithub(statut: number, corps: unknown): StepOutcome {
  if (statut === 404) {
    return { state: "ALREADY_ABSENT" };
  }

  if (statut < 200 || statut >= 300) {
    const dit = messageDuCorps(corps);
    return {
      state: "FAILED",
      error: `GitHub a répondu ${statut}${dit === null ? "" : ` : ${dit}`}`,
      retryable: reprenable(statut),
    };
  }

  return {
    state: "SUCCEEDED",
    evidence:
      "Retiré de l'organisation, équipes comprises. Une invitation en attente est annulée de la même façon.",
  };
}

/**
 * Le retrait écrit, et les refus qui le précèdent, dans l'ordre de l'octroi : simulation,
 * credential, étape. Un administrateur est refusé ici aussi, l'étape qui le vise étant
 * manuelle par construction.
 */
export async function executerRetrait(
  sonder: Sonde,
  supprimer: Suppression,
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
      error: `${CREDENTIAL_ADMIN} n'est pas configuré, aucune écriture n'est possible sur les membres de l'organisation. L'étape est à faire à la main. ${RUNBOOK}`,
      retryable: false,
    };
  }

  const cible = cibleDeRetrait(step);
  if (cible?.role !== "member") {
    return {
      state: "FAILED",
      error: `Cette étape ne vise pas un membre désigné par son compte. Elle est à faire à la main. ${RUNBOOK}`,
      retryable: false,
    };
  }

  let reponse: ReponseGithub;
  try {
    const login = await loginActuel(sonder, cible);
    if (login === null) {
      return { state: "ALREADY_ABSENT" };
    }
    reponse = await supprimer(
      cheminDAppartenance({ organisation: cible.organisation, compte: login }),
    );
  } catch (cause: unknown) {
    // Une panne ne dit rien de l'écriture : la reprise repassera par le précheck.
    return { state: "FAILED", error: message(cause), retryable: true };
  }

  return interpreterRetraitGithub(reponse.statut, reponse.corps);
}

/**
 * L'étape qui retire une seule place : une équipe quand l'accès en est une, l'organisation
 * sinon. Un dépôt n'a pas de voie ici, et le socle écrit alors l'étape à la main.
 */
export function planifierRetraitPrecisGithub(
  organisations: readonly string[],
  acces: ObservedAccess,
  sujet: Personne,
  ecriturePossible: boolean,
): readonly PlannedStep[] {
  const ressource = acces.resourceExternalId ?? "";
  if (organisations.includes(ressource)) {
    return planifierRetraitGithub([ressource], { ...sujet, acces: [acces] }, ecriturePossible);
  }

  const [organisation = "", equipe = "", ...reste] = ressource.split("#");
  if (!organisations.includes(organisation) || !IDENTIFIANT.test(equipe) || reste.length > 0) {
    return [];
  }

  const { username } = sujet;
  const nom = acces.resourceLabel ?? `Équipe ${equipe}`;
  const compte = acces.identityHandle ?? acces.identityExternalId;
  const compteSur = IDENTIFIANT.test(acces.identityExternalId);
  const auto = compteSur && ecriturePossible;
  const raison = compteSur
    ? ` Aucune voie automatique n'est praticable, il manque : ${CREDENTIAL_ADMIN}.`
    : " Le compte n'a pas d'identifiant GitHub relevé.";

  return [
    {
      systemKey: "github",
      capability: "revoke",
      tier: auto ? "auto" : "manual",
      action: ACTION_RETRAIT_EQUIPE,
      label: `Retirer ${username} (compte ${compte}) de « ${nom} », organisation ${organisation}`,
      params: { organisation, equipe, username, identifiant: acces.identityExternalId },
      riskLevel: "medium",
      expectedState: { membre: false },
      idempotencyKey: `github:${organisation}#${equipe}:revoke:${username}`,
      ...(auto
        ? {}
        : {
            manual: {
              title: `Retirer ${username} de « ${nom} »`,
              runbook: `${RUNBOOK_RETRAIT_EQUIPE}${raison}`,
              deeplink: `https://github.com/orgs/${organisation}/teams`,
              doneWhen: `${compte} n'apparaît plus dans les membres de « ${nom} ».`,
            },
          }),
    },
  ];
}

interface CibleDeRetraitDEquipe {
  organisation: string;
  equipe: string;
  identifiant: string;
}

function cibleDeRetraitDEquipe(step: PlannedStep): CibleDeRetraitDEquipe | null {
  const { organisation, equipe, identifiant } = step.params;

  return step.action === ACTION_RETRAIT_EQUIPE &&
    typeof organisation === "string" &&
    organisation.length > 0 &&
    typeof equipe === "string" &&
    IDENTIFIANT.test(equipe) &&
    typeof identifiant === "string" &&
    IDENTIFIANT.test(identifiant)
    ? { organisation, equipe, identifiant }
    : null;
}

/**
 * L'adresse de l'équipe par ses identifiants numériques, une équipe se renommant comme un
 * compte. Elle est relue à chaque fois : GitHub rend le même 404 pour une personne absente
 * et pour une équipe que le jeton ne voit pas, et une absence n'est sûre qu'une fois
 * l'équipe vue.
 */
async function cheminDeLEquipe(sonder: Sonde, cible: CibleDeRetraitDEquipe): Promise<string> {
  const deLOrganisation = `/orgs/${encodeURIComponent(cible.organisation)}`;
  const lue = await sonder(deLOrganisation);
  const id =
    lue.statut === 200 && typeof lue.corps === "object" && lue.corps !== null
      ? (lue.corps as Record<string, unknown>)["id"]
      : null;
  if (typeof id !== "number") {
    throw new GithubError(
      deLOrganisation,
      `${lue.statut} : l'organisation n'a pas pu être relue, rien n'est décidé dessus`,
    );
  }

  const chemin = `/organizations/${id}/team/${cible.equipe}`;
  const { statut } = await sonder(chemin);
  if (statut !== 200) {
    throw new GithubError(
      chemin,
      `${statut} : l'équipe n'a pas pu être relue. Vérifiez qu'elle existe encore et que ${CREDENTIAL_ADMIN} couvre ${cible.organisation}.`,
    );
  }

  return chemin;
}

type PlaceDansLEquipe = { presente: false } | { presente: true; chemin: string };

async function placeDansLEquipe(
  sonder: Sonde,
  cible: CibleDeRetraitDEquipe,
): Promise<PlaceDansLEquipe> {
  const login = await loginActuel(sonder, cible);
  if (login === null) {
    return { presente: false };
  }

  const chemin = `${await cheminDeLEquipe(sonder, cible)}/memberships/${encodeURIComponent(login)}`;
  const { statut, corps } = await sonder(chemin);
  if (statut === 404) {
    return { presente: false };
  }

  const { etat } = appartenanceLue(corps);
  if (statut !== 200 || etat === null || !ETATS_PRESENTS.includes(etat)) {
    throw new GithubError(
      chemin,
      `${statut} : l'appartenance à l'équipe n'a pas pu être constatée, rien n'est décidé dessus`,
    );
  }

  return { presente: true, chemin };
}

export async function constaterRetraitDEquipe(
  sonder: Sonde,
  step: PlannedStep,
): Promise<PrecheckResult> {
  const cible = cibleDeRetraitDEquipe(step);
  if (!cible) {
    return { state: "READY" };
  }

  const place = await placeDansLEquipe(sonder, cible);
  return { state: place.presente ? "READY" : "ALREADY_ABSENT" };
}

export async function executerRetraitDEquipe(
  sonder: Sonde,
  supprimer: Suppression,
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
      error: `${CREDENTIAL_ADMIN} n'est pas configuré, aucune écriture n'est possible sur les membres d'une équipe. L'étape est à faire à la main. ${RUNBOOK_RETRAIT_EQUIPE}`,
      retryable: false,
    };
  }

  const cible = cibleDeRetraitDEquipe(step);
  if (!cible) {
    return {
      state: "FAILED",
      error: `Cette étape ne désigne pas une équipe et un compte. Elle est à faire à la main. ${RUNBOOK_RETRAIT_EQUIPE}`,
      retryable: false,
    };
  }

  try {
    const place = await placeDansLEquipe(sonder, cible);
    if (!place.presente) {
      return { state: "ALREADY_ABSENT" };
    }

    const { statut, corps } = await supprimer(place.chemin);
    const accepte = statut >= 200 && statut < 300;
    // GitHub répond aussi 404 quand le droit manque : seule la relecture dit si la place est
    // libérée.
    if (accepte || statut === 404) {
      if ((await placeDansLEquipe(sonder, cible)).presente) {
        return {
          state: "FAILED",
          error: `GitHub a ${accepte ? "accepté le retrait" : "répondu 404 au retrait"}, mais la personne figure encore dans l'équipe. L'étape est à finir à la main. ${RUNBOOK_RETRAIT_EQUIPE}`,
          retryable: false,
        };
      }
      return accepte
        ? {
            state: "SUCCEEDED",
            evidence: "Retiré de l'équipe. La place dans l'organisation reste en l'état.",
          }
        : { state: "ALREADY_ABSENT" };
    }

    const dit = messageDuCorps(corps);
    return {
      state: "FAILED",
      error: `GitHub a répondu ${statut}${dit === null ? "" : ` : ${dit}`}`,
      retryable: reprenable(statut),
    };
  } catch (cause: unknown) {
    // Une panne ne dit rien de l'écriture : la reprise repassera par le précheck.
    return { state: "FAILED", error: message(cause), retryable: true };
  }
}

/**
 * Un appel unitaire qui rend le statut au lieu de lever dessus : ce qu'une lecture
 * d'appartenance doit décider tient dans le code de retour, un 404 y disant « personne
 * n'est là » et non « la lecture a échoué ».
 */
async function appeler(
  methode: "GET" | "PUT" | "DELETE",
  chemin: string,
  jeton: string | undefined,
  corps?: unknown,
): Promise<ReponseGithub> {
  if (!jeton) {
    throw new GithubError(chemin, "aucun jeton GitHub configuré");
  }

  let reponse: Response;
  try {
    reponse = await fetch(`${API}${chemin}`, {
      method: methode,
      headers: {
        authorization: `Bearer ${jeton}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(corps === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(corps === undefined ? {} : { body: JSON.stringify(corps) }),
      signal: AbortSignal.timeout(DELAI_MS),
    });
  } catch (cause: unknown) {
    throw new GithubError(chemin, message(cause));
  }

  return { statut: reponse.status, corps: analyser(await reponse.text().catch(() => "")) };
}

/**
 * Un corps illisible n'est pas une panne : plusieurs réponses de l'API n'en portent
 * aucun, et leur statut suffit à les interpréter.
 */
function analyser(texte: string): unknown {
  try {
    return texte.length > 0 ? JSON.parse(texte) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * La lecture qui autorise une écriture passe par le jeton qui écrira, et ne se rabat
 * sur celui de collecte qu'à défaut : un 404 ne vaut « personne n'est là » que lu par
 * ce jeton-là. Deux jetons émis séparément peuvent voir deux périmètres
 * d'organisations, et GitHub rend 404 aussi bien pour « aucune adhésion » que pour
 * « hors du périmètre de ce jeton ». Lu par le plus étroit des deux, ce 404 ferait
 * passer un membre en place pour un absent, et l'écriture élèverait son rôle au lieu
 * de l'inviter.
 *
 * Le repli garde exactement ce qui le justifie : sans jeton d'écriture, l'étape est
 * manuelle et aucune écriture ne peut suivre le constat, donc le précheck tourne quand
 * même et évite d'envoyer quelqu'un faire ce qui est déjà fait.
 */
const sonder: Sonde = (chemin) =>
  appeler("GET", chemin, env.GITHUB_ADMIN_TOKEN ?? env.GITHUB_TOKEN);

const sonderEnLecture: Sonde = (chemin) => appeler("GET", chemin, env.GITHUB_TOKEN);

const ecrire: Ecriture = (chemin, corps) => appeler("PUT", chemin, env.GITHUB_ADMIN_TOKEN, corps);

const supprimer: Suppression = (chemin) => appeler("DELETE", chemin, env.GITHUB_ADMIN_TOKEN);

const nommerUnSiege = nommerLesRoles({
  admin: "Propriétaire de l'organisation",
  member: "Membre",
});

function libelleDuRole(role: string): string {
  return role.startsWith("invite:")
    ? `Invitation en attente (${nommerUnSiege(roleDuSiege(role)).toLowerCase()})`
    : nommerUnSiege(role);
}

export const CONTRAT_GITHUB: ConnectorContract = {
  key: "github",
  label: "GitHub",
  criticality: "high",
  runbook: RUNBOOK,
  /**
   * Un login GitHub est deja un identifiant court et stable, et il se suffit. Une
   * invitation n'en a pas encore : elle porte l'adresse invitee, dont le fragment vaut
   * mieux que rien, ou a defaut la phrase que la collecte fabrique pour la nommer, qui
   * n'identifie aucun compte et ne doit donc pas devenir une cle.
   */
  accountSlug: ({ handle }) => {
    if (handle.includes("@")) {
      return fragmentDAdresse(handle);
    }
    return handle.startsWith("invitation ") ? "" : enKebab(handle);
  },
  libelleDuRole,
  credentials: [
    {
      id: CREDENTIAL,
      source: "env",
      scopeNote:
        "Jeton fine-grained restreint, en lecture seule, aux organisations déclarées sous connectors.github.organisations. Seul système du catalogue dont le fournisseur sait émettre un credential nativement restreint, donc sans proxy.",
      nominative: false,
    },
    {
      id: CREDENTIAL_ADMIN,
      source: "env",
      scopeNote:
        "Jeton fine-grained restreint aux mêmes organisations, mais porteur de l'écriture sur leurs membres. Il sait inviter, changer un rôle et retirer, dans l'organisation comme dans ses équipes. Distinct du jeton de lecture pour que la collecte nocturne n'en dispose jamais.",
      nominative: false,
    },
  ],
  capabilities: {
    list: [{ requires: [CREDENTIAL], tier: "auto", runbook: RUNBOOK_LECTURE }],
    reference: [{ requires: [CREDENTIAL], tier: "auto", runbook: RUNBOOK_LECTURE }],
    // La voie manuelle est inconditionnelle et reste déclarée sous la voie
    // automatique : un chemin auto qui tombe redevient un chemin manuel, et sans
    // elle un jeton d'administration absent ferait disparaître l'octroi au lieu de le
    // dégrader.
    grant: [
      {
        requires: [CREDENTIAL_ADMIN],
        tier: "auto",
        reversibleForDays: REVERSIBLE_JOURS,
        runbook: RUNBOOK_OCTROI,
      },
      { requires: [], tier: "manual", runbook: RUNBOOK_OCTROI },
    ],
    revoke: [
      { requires: [CREDENTIAL_ADMIN], tier: "auto", runbook: RUNBOOK },
      { requires: [], tier: "manual", runbook: RUNBOOK },
    ],
  },
  scopeSchema: SCOPE,
  configSchema: CONFIG,
};

/**
 * Le connecteur reçoit sa configuration, il ne va pas la chercher : c'est ce qui le
 * laisse testable sans système de fichiers, dans le sens où sa lecture va déjà.
 *
 * L'accesseur est paresseux parce que ce module est importé par la collecte, par le
 * web et par la génération de schéma : résoudre à l'import exigerait une politique
 * valide du simple fait de charger le module.
 */
export function creerGithub(lireConfig: () => ConfigGithub): Connector {
  return {
    contract: CONTRAT_GITHUB,

    probe: () =>
      Promise.resolve([
        {
          id: CREDENTIAL,
          available: Boolean(env.GITHUB_TOKEN),
          ...(env.GITHUB_TOKEN
            ? {}
            : { unavailableReason: "GITHUB_TOKEN absent de l'environnement" }),
          checkedAt: new Date(),
        },
        {
          id: CREDENTIAL_ADMIN,
          available: Boolean(env.GITHUB_ADMIN_TOKEN),
          ...(env.GITHUB_ADMIN_TOKEN
            ? {}
            : { unavailableReason: "GITHUB_ADMIN_TOKEN absent de l'environnement" }),
          checkedAt: new Date(),
        },
      ]),

    list: (): Promise<CollectResult> => collecter(lireTout, lireConfig().organisations),

    plan: (intent) => {
      if (intent.subject.kind !== "person") {
        return Promise.resolve([]);
      }

      // Un octroi ne se décide qu'avec son scope, et le scope vient du profil : il
      // passe donc par `planifierOctroi`, qui appelle la même fonction que voici. Sans
      // scope, aucune étape : émettre ici une adhésion par défaut donnerait à toute
      // arrivée un accès que personne n'a demandé, et ferait sortir le même octroi
      // sous deux clés que le dédoublonnage ne rapprocherait pas.
      if (intent.kind === "grant") {
        const lu = SCOPE.safeParse(intent.scope);

        return Promise.resolve(
          lu.success
            ? planifierOctroiGithub(lu.data, intent.subject, Boolean(env.GITHUB_ADMIN_TOKEN))
            : [],
        );
      }

      return Promise.resolve([
        ...planifierRetraitGithub(
          lireConfig().organisations,
          intent.subject,
          Boolean(env.GITHUB_ADMIN_TOKEN),
        ),
        ...planifierObjetsGithub(intent.subject.references ?? []),
      ]);
    },

    /**
     * Le tier se décide ici parce que le connecteur est le seul à connaître les deux
     * faits qui le fixent : son credential d'écriture, qu'il sonde déjà, et
     * l'identifiant sûr que le socle lui passe ou ne lui passe pas.
     */
    planifierOctroi: (scope, sujet) =>
      planifierOctroiGithub(scope as ScopeGithub, sujet, Boolean(env.GITHUB_ADMIN_TOKEN)),

    planifierRetrait: (acces, sujet) =>
      sujet.kind === "person"
        ? planifierRetraitPrecisGithub(
            lireConfig().organisations,
            acces,
            sujet,
            Boolean(env.GITHUB_ADMIN_TOKEN),
          )
        : [],

    // Une invitation en attente est un accès accordé, que la collecte range sous
    // `invite:` et sous le vocabulaire des invitations, où un membre s'écrit direct_member.
    // Un administrateur tient aussi l'accès d'un membre : une promotion se fait hors de
    // l'outil, le précheck refusant tout changement de rôle.
    accesDeLOctroi: ({ action, params }) => {
      const { organisation, role, equipe } = params;
      if (action === ACTION_OCTROI_EQUIPE) {
        // Par son adresse : la collecte range une équipe sous son identifiant numérique, que
        // le modèle ne connaît pas. Un responsable de l'équipe en est aussi membre.
        return typeof organisation === "string" && typeof equipe === "string"
          ? {
              ressource: { url: adresseDeLEquipe(organisation, equipe) },
              parent: { externalId: organisation, couverts: rolesReleves("member") },
              roles: ["member", "maintainer"],
              couverts: ["member"],
            }
          : undefined;
      }
      if (
        action !== ACTION_OCTROI ||
        typeof organisation !== "string" ||
        typeof role !== "string"
      ) {
        return undefined;
      }
      const tenants = role === "member" ? ["member", "admin"] : [role];
      return {
        ressource: { externalId: organisation },
        roles: tenants.flatMap(rolesReleves),
        couverts: (role === "admin" ? ["member", "admin"] : [role]).flatMap(rolesReleves),
      };
    },

    precheck: (step) => {
      if (step.action === ACTION_RETRAIT) {
        return constaterRetrait(sonder, sonderEnLecture, step);
      }
      return step.action === ACTION_RETRAIT_EQUIPE
        ? constaterRetraitDEquipe(sonder, step)
        : constaterAppartenance(sonder, step);
    },

    execute: (step, ctx) => {
      const ecriturePossible = Boolean(env.GITHUB_ADMIN_TOKEN);
      if (step.action === ACTION_RETRAIT) {
        return executerRetrait(sonder, supprimer, ecriturePossible, step, ctx);
      }
      return step.action === ACTION_RETRAIT_EQUIPE
        ? executerRetraitDEquipe(sonder, supprimer, ecriturePossible, step, ctx)
        : executerOctroi(ecrire, ecriturePossible, step, ctx);
    },
  };
}
