import { z } from "zod";
import { enKebab, fragmentDAdresse } from "@/core/compte-de-service";
import {
  type CollectError,
  type CollectResult,
  type Connector,
  type ConnectorContract,
  type CredentialProbe,
  nommerLesRoles,
  type ObservedDetail,
  type ObservedGrant,
  type ObservedIdentity,
  type ObservedResource,
  type PlannedStep,
} from "@/core/connector";
import { lireChaque } from "@/core/lecture";
import { env } from "@/lib/env";

import { planifierRetraitManuel } from "./retrait-manuel";

const HOTE = "https://api.scaleway.com";

const CREDENTIAL = "scaleway:api";

/** La seule adresse de la console que la documentation de Scaleway atteste. */
const CONSOLE_DES_COMPTES = "https://console.scaleway.com/iam/users";

const RUNBOOK =
  "Dans « IAM & API keys », onglet « Users », supprimer le compte de la personne. Ses clés d'API partent avec lui. Si la collecte utilise sa clé, la remplacer avant. Le propriétaire de l'organisation ne se supprime pas.";

const RUNBOOK_LECTURE =
  "Vérifier que la clé API répond encore et qu'elle porte toujours les droits de lecture des comptes, des groupes, des applications, des clés d'API et du journal d'audit de l'organisation. La collecte se relance par « pnpm sync ».";

const ACTION_RETRAIT = "retirer-de-l-organisation";

const RUNBOOK_APPLICATIONS =
  "Dans « IAM & API keys », onglet « Applications », vérifier à quoi sert chaque application nommée. Si plus rien ne l'utilise, supprimer ses clés d'API puis l'application. Sinon, remplacer ses clés d'API, que la personne a pu garder.";

const ACTION_RETRAIT_APPLICATIONS = "retirer-les-applications";

/** Large pour une seule réponse, court devant une nuit de collecte bloquée. */
const DELAI_MS = 15_000;

/** L'attente avant de retenter une lecture qui a échoué pour une cause passagère. */
const ESPACEMENT_MS = 2_000;

/** Le plafond que l'API accepte. */
const TAILLE_DE_PAGE = 100;

/** Dix mille éléments : au-delà, la boucle tourne sur une réponse qui ne finit pas. */
const PAGES_MAX = 100;

/** L'API ne dit pas où elle range les événements de l'IAM : les deux régions se lisent. */
const REGIONS_DU_JOURNAL = ["fr-par", "nl-ams"] as const;

/** Sans borne, l'API ne rend que la dernière heure. */
const DEBUT_DU_JOURNAL = "2024-01-01T00:00:00Z";

const JOURNAL = "journal d'audit";

const ROLE_PROPRIETAIRE = "owner";
const ROLE_MEMBRE = "member";
const ROLE_APPLICATION = "application";

/**
 * Le nom d'une application est libre. Sans ce préfixe, une application nommée comme une
 * adresse ou comme un username se rattacherait d'office à la personne qui les porte.
 */
const PREFIXE_APPLICATION = "application ";

/** Le tag qu'une application porte quand elle sert une startup, « startup=<nom> ». */
const TAG_STARTUP = "startup=";

export type ListeScaleway = "users" | "groups" | "applications" | "api-keys";

/**
 * La lecture distante, séparée de l'assemblage : ce qui appelle le réseau d'un côté, ce
 * qui décide de l'autre, faute de quoi le connecteur ne se teste pas sans clé.
 */
export type LecteurScaleway = (liste: ListeScaleway, page: number) => Promise<unknown>;

export type RegionDuJournal = (typeof REGIONS_DU_JOURNAL)[number];

/** Le journal se pagine par jeton et n'annonce aucun total, contrairement aux listes de l'IAM. */
export type LecteurDuJournal = (
  region: RegionDuJournal,
  jeton: string | undefined,
) => Promise<unknown>;

export type Pause = (ms: number) => Promise<void>;

/** Une lecture qui n'a pas abouti, et le statut qui dit si elle peut aboutir plus tard. */
export class ErreurDeLecture extends Error {
  readonly statut: number;

  constructor(texte: string, statut: number) {
    super(texte);
    this.name = "ErreurDeLecture";
    this.statut = statut;
  }
}

const attendre: Pause = (ms) => new Promise((resoudre) => setTimeout(resoudre, ms));

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function passagere(cause: unknown): boolean {
  if (cause instanceof ErreurDeLecture) {
    return cause.statut === 408 || cause.statut === 429 || cause.statut >= 500;
  }
  return cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError");
}

/**
 * Une lecture qui a échoué pour une cause passagère est retentée une fois, et une seule. Une
 * clé refusée se refuserait à l'identique au second essai.
 */
export function avecReprise<A extends unknown[]>(
  lire: (...cible: A) => Promise<unknown>,
  pause: Pause = attendre,
): (...cible: A) => Promise<unknown> {
  return async (...cible) => {
    try {
      return await lire(...cible);
    } catch (cause: unknown) {
      if (!passagere(cause)) {
        throw cause;
      }
      await pause(ESPACEMENT_MS);
      return lire(...cible);
    }
  };
}

const erreurSchema = z.object({ message: z.string().min(1) });

export async function interroger(url: URL, secret: string): Promise<unknown> {
  const reponse = await fetch(url, {
    headers: { "x-auth-token": secret, accept: "application/json" },
    // `fetch` n'a aucun délai par défaut : une réponse qui ne vient jamais gèlerait la
    // collecte entière, qui tourne la nuit sans personne pour la relancer.
    signal: AbortSignal.timeout(DELAI_MS),
  });

  if (!reponse.ok) {
    const corps = erreurSchema.safeParse(await reponse.json().catch(() => null));
    throw new ErreurDeLecture(
      `${reponse.status} ${corps.success ? corps.data.message : reponse.statusText}`,
      reponse.status,
    );
  }

  // Le message d'une erreur de syntaxe cite le corps, donc parfois une adresse IP du journal.
  return reponse.json().catch((cause: unknown) => {
    throw cause instanceof SyntaxError
      ? new ErreurDeLecture("réponse illisible, JSON invalide", reponse.status)
      : cause;
  });
}

function lecteurDistant(secret: string, organisation: string): LecteurScaleway {
  return (liste, page) => {
    const url = new URL(`/iam/v1alpha1/${liste}`, HOTE);
    url.searchParams.set("organization_id", organisation);
    url.searchParams.set("page", String(page));
    url.searchParams.set("page_size", String(TAILLE_DE_PAGE));
    return interroger(url, secret);
  };
}

function journalDistant(secret: string, organisation: string): LecteurDuJournal {
  return (region, jeton) => {
    const url = new URL(`/audit-trail/v1alpha1/regions/${region}/events`, HOTE);
    url.searchParams.set("organization_id", organisation);
    url.searchParams.set("method_name", "CreateApplication");
    url.searchParams.set("recorded_after", DEBUT_DU_JOURNAL);
    url.searchParams.set("page_size", String(TAILLE_DE_PAGE));
    if (jeton) {
      url.searchParams.set("page_token", jeton);
    }
    return interroger(url, secret);
  };
}

/**
 * Calé sur ce que le connecteur lit, et rien de plus. `locked` est facultatif pour qu'un
 * compte ne soit pas écarté le jour où le champ disparaît : sa disparition se surveille
 * plutôt, dans `assembler`.
 */
const compteSchema = z.object({
  id: z.string().min(1),
  email: z.string().min(1),
  type: z.string().min(1),
  locked: z.boolean().optional(),
});

const groupeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  user_ids: z.array(z.string().min(1)),
  application_ids: z.array(z.string().min(1)).optional(),
  managed: z.boolean().optional(),
});

const applicationSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  created_at: z.string().nullish(),
  tags: z.array(z.string()).optional(),
  managed: z.boolean().optional(),
});

/** L'identifiant de la clé n'est pas lu : la compter suffit, et rien ne doit le stocker. */
const cleSchema = z
  .object({
    user_id: z.string().nullish(),
    application_id: z.string().nullish(),
    expires_at: z.string().nullish(),
  })
  .refine((cle) => Boolean(cle.user_id) !== Boolean(cle.application_id), {
    message: "la clé ne désigne pas un porteur et un seul",
  });

/**
 * Un événement porte aussi l'adresse IP, l'agent et le corps de la requête. Ils ne sont pas
 * lus, et rien ne doit les stocker.
 */
const creationSchema = z.object({
  status_code: z.number().int(),
  principal: z.object({ id: z.string().min(1) }),
  resources: z.array(z.object({ id: z.string().min(1) })).min(1),
});

/** Une création refusée peut ne désigner ni auteur ni application, elle s'écarte avant lecture. */
const creationRefuseeSchema = z.object({ status_code: z.number().int().gte(400) });

const pageDuJournalSchema = z.object({
  events: z.array(z.unknown()),
  next_page_token: z.string().nullish(),
});

export type Compte = z.infer<typeof compteSchema>;
export type Groupe = z.infer<typeof groupeSchema>;
export type Application = z.infer<typeof applicationSchema>;
export type Cle = z.infer<typeof cleSchema>;

const elementsSchema = z.array(z.unknown());
const totalSchema = z.number().int().nonnegative();

const ENVELOPPES: Record<ListeScaleway, z.ZodType<{ lot: unknown[]; total: number }>> = {
  users: z
    .object({ users: elementsSchema, total_count: totalSchema })
    .transform((corps) => ({ lot: corps.users, total: corps.total_count })),
  groups: z
    .object({ groups: elementsSchema, total_count: totalSchema })
    .transform((corps) => ({ lot: corps.groups, total: corps.total_count })),
  applications: z
    .object({ applications: elementsSchema, total_count: totalSchema })
    .transform((corps) => ({ lot: corps.applications, total: corps.total_count })),
  "api-keys": z
    .object({ api_keys: elementsSchema, total_count: totalSchema })
    .transform((corps) => ({ lot: corps.api_keys, total: corps.total_count })),
};

const NOM_DE_LA_LISTE: Record<ListeScaleway, string> = {
  users: "comptes",
  groups: "groupes",
  applications: "applications",
  "api-keys": "clés d'API",
};

type ListeLue = { elements: unknown[]; erreurs: CollectError[] } | { echec: CollectError };

/**
 * Enchaîne les pages jusqu'au total annoncé. Chaque liste de l'IAM annonce le sien, et
 * c'est ce qui prouve qu'une lecture est complète : une liste qui n'y arrive pas rend une
 * erreur unitaire, donc un passage qui ne date aucune disparition.
 */
export async function lireLaListe(lire: LecteurScaleway, liste: ListeScaleway): Promise<ListeLue> {
  const scope = NOM_DE_LA_LISTE[liste];
  const elements: unknown[] = [];
  let annonce = 0;

  for (let page = 1; page <= PAGES_MAX; page++) {
    let brut: unknown;
    try {
      brut = await lire(liste, page);
    } catch (cause: unknown) {
      return { echec: { scope, message: message(cause) } };
    }

    const enveloppe = ENVELOPPES[liste].safeParse(brut);
    if (!enveloppe.success) {
      return {
        echec: { scope, message: "réponse illisible, sans liste ou sans total annoncé" },
      };
    }

    const { lot, total } = enveloppe.data;
    annonce = total;
    elements.push(...lot);

    if (lot.length === 0 || elements.length >= annonce) {
      break;
    }
  }

  return {
    elements,
    erreurs:
      elements.length === annonce
        ? []
        : [
            {
              scope,
              message: `${elements.length} lus pour ${annonce} annoncés, la lecture n'est pas complète`,
            },
          ],
  };
}

async function lireEtValider<T>(
  lire: LecteurScaleway,
  liste: ListeScaleway,
  schema: z.ZodType<T>,
  quoi: string,
): Promise<{ items: T[] | undefined; erreurs: CollectError[] }> {
  const lue = await lireLaListe(lire, liste);
  if ("echec" in lue) {
    return { items: undefined, erreurs: [lue.echec] };
  }
  const { items, erreurs } = lireChaque(lue.elements, schema, quoi);
  const scope = NOM_DE_LA_LISTE[liste];
  return {
    items,
    erreurs: [...lue.erreurs, ...erreurs.map((texte) => ({ scope, message: texte }))],
  };
}

/** L'auteur de chaque création, par application. `complet` dit si l'absence prouve quelque chose. */
interface Createurs {
  parApplication: ReadonlyMap<string, string>;
  complet: boolean;
}

async function lireLesCreateurs(
  lire: LecteurDuJournal,
): Promise<{ createurs: Createurs; erreurs: CollectError[] }> {
  const parApplication = new Map<string, string>();
  const erreurs: CollectError[] = [];

  for (const region of REGIONS_DU_JOURNAL) {
    const signaler = (texte: string) =>
      erreurs.push({ scope: JOURNAL, message: `${region} : ${texte}` });
    let jeton: string | undefined;

    for (let page = 1; page <= PAGES_MAX; page++) {
      let brut: unknown;
      try {
        brut = await lire(region, jeton);
      } catch (cause: unknown) {
        signaler(message(cause));
        break;
      }

      const lue = pageDuJournalSchema.safeParse(brut);
      if (!lue.success) {
        signaler("réponse illisible, sans liste d'événements");
        break;
      }

      const abouties = lue.data.events.filter(
        (evenement) => !creationRefuseeSchema.safeParse(evenement).success,
      );
      const creations = lireChaque(abouties, creationSchema, "création");
      creations.erreurs.forEach(signaler);
      for (const { principal, resources } of creations.items) {
        for (const { id } of resources) {
          parApplication.set(id, principal.id);
        }
      }

      jeton = lue.data.next_page_token || undefined;
      if (!jeton) {
        break;
      }
      if (page === PAGES_MAX) {
        signaler(`${PAGES_MAX} pages lues sans atteindre la fin`);
      }
    }
  }

  return { createurs: { parApplication, complet: erreurs.length === 0 }, erreurs };
}

const ETAT_VERROUILLE: ObservedDetail = { label: "État du compte", value: "verrouillé" };

const DATE_FR = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "long",
  timeZone: "Europe/Paris",
});

/** `Intl` lève sur une date invalide, et une seule ferait échouer toute la collecte. */
function dateLisible(valeur: string): string | null {
  const date = new Date(valeur);
  return Number.isNaN(date.getTime()) ? null : DATE_FR.format(date);
}

type ClesParPorteur = ReadonlyMap<string, readonly Cle[]>;

function parPorteur(cles: readonly Cle[]): ClesParPorteur {
  const rangees = new Map<string, Cle[]>();
  for (const cle of cles) {
    const porteur = cle.application_id || cle.user_id || "";
    rangees.set(porteur, [...(rangees.get(porteur) ?? []), cle]);
  }
  return rangees;
}

function detailsDesCles(cles: readonly Cle[]): ObservedDetail[] {
  const sansExpiration = cles.filter((cle) => !cle.expires_at).length;
  return [
    { label: "Clés d'API", value: String(cles.length) },
    ...(sansExpiration > 0
      ? [{ label: "Clés d'API sans date d'expiration", value: String(sansExpiration) }]
      : []),
  ];
}

function detailsDuCompte(compte: Compte, cles: ClesParPorteur | undefined): ObservedDetail[] {
  const siennes = cles?.get(compte.id) ?? [];
  return [
    // Une information du compte et non un rôle : verrouiller puis déverrouiller ferait
    // sinon disparaître puis réapparaître l'accès, comme une coupure suivie d'un octroi.
    ...(compte.locked === true ? [ETAT_VERROUILLE] : []),
    ...(siennes.length > 0 ? detailsDesCles(siennes) : []),
  ];
}

function detailsDeLApplication(
  application: Application,
  cles: ClesParPorteur | undefined,
  createur: string | undefined,
): ObservedDetail[] {
  const startups = (application.tags ?? [])
    .filter((tag) => tag.startsWith(TAG_STARTUP))
    .map((tag) => tag.slice(TAG_STARTUP.length).trim())
    .filter((nom) => nom !== "");
  const creation = application.created_at ? dateLisible(application.created_at) : null;

  return [
    ...(startups.length > 0 ? [{ label: "Startup", value: startups.join(", ") }] : []),
    ...(creation ? [{ label: "Création", value: creation }] : []),
    ...(createur ? [{ label: "Créée par", value: createur }] : []),
    ...(cles ? detailsDesCles(cles.get(application.id) ?? []) : []),
    ...(application.managed === true ? [{ label: "Gestion", value: "par Scaleway" }] : []),
  ];
}

/** Une liste vaut `undefined` quand sa lecture a échoué, ce qui rend le passage partiel. */
export interface ListesLues {
  comptes: readonly Compte[];
  groupes: readonly Groupe[] | undefined;
  applications: readonly Application[] | undefined;
  cles: readonly Cle[] | undefined;
  createurs: Createurs | undefined;
}

/**
 * Affiché, jamais rattaché : qui crée une application n'en est pas forcément responsable.
 * Rien ne se dit d'une création absente d'un journal lu en partie.
 */
function nommerLeCreateur(
  application: Application,
  { comptes, applications, createurs }: ListesLues,
): string | undefined {
  if (!createurs) {
    return undefined;
  }
  const id = createurs.parApplication.get(application.id);
  if (!id) {
    return createurs.complet ? "inconnu" : undefined;
  }
  const compte = comptes.find((candidat) => candidat.id === id);
  if (compte) {
    return compte.email;
  }
  const autre = applications?.find((candidate) => candidate.id === id);
  return autre ? `${PREFIXE_APPLICATION}${autre.name}` : `compte non retrouvé (${id})`;
}

/**
 * Chaque compte porte un accès à l'organisation, de rôle `owner` ou `member`, chaque
 * application un accès de rôle `application`, et chaque appartenance à un groupe un accès à
 * ce groupe. Ce qu'un groupe donne n'est pas lu : son nom dit le type d'accès.
 *
 * Les groupes que Scaleway gère lui-même sont écartés : leur appartenance est implicite et
 * jamais listée, si bien qu'ils se liraient vides.
 */
export function assembler(
  organisation: string,
  listes: ListesLues,
): {
  identites: ObservedIdentity[];
  ressources: ObservedResource[];
  acces: ObservedGrant[];
  erreurs: CollectError[];
} {
  const { comptes, groupes, applications, cles } = listes;
  const erreurs: CollectError[] = [];
  const identites: ObservedIdentity[] = [];
  const acces: ObservedGrant[] = [];
  const comptesConnus = new Set<string>();
  const applicationsConnues = new Set<string>();
  const clesParPorteur = cles && parPorteur(cles);

  for (const compte of comptes) {
    if (comptesConnus.has(compte.id)) {
      erreurs.push({ scope: "comptes", itemRef: compte.id, message: "compte rendu deux fois" });
      continue;
    }
    comptesConnus.add(compte.id);

    const details = detailsDuCompte(compte, clesParPorteur);
    identites.push({
      externalId: compte.id,
      idKind: "opaque",
      handle: compte.email,
      emails: [compte.email],
      ...(details.length > 0 ? { details } : {}),
    });

    acces.push({
      identityExternalId: compte.id,
      resourceExternalId: organisation,
      role: compte.type,
    });
  }

  if (comptes.length > 0 && comptes.every((compte) => compte.locked === undefined)) {
    erreurs.push({
      scope: "comptes",
      message: `aucun des ${comptes.length} comptes lus ne porte locked, la forme de la réponse a changé et les comptes verrouillés passeraient pour actifs`,
    });
  }

  for (const application of applications ?? []) {
    if (applicationsConnues.has(application.id)) {
      erreurs.push({
        scope: "applications",
        itemRef: application.id,
        message: "application rendue deux fois",
      });
      continue;
    }
    applicationsConnues.add(application.id);

    const details = detailsDeLApplication(
      application,
      clesParPorteur,
      nommerLeCreateur(application, listes),
    );
    identites.push({
      externalId: application.id,
      idKind: "opaque",
      handle: `${PREFIXE_APPLICATION}${application.name}`,
      ...(details.length > 0 ? { details } : {}),
    });

    acces.push({
      identityExternalId: application.id,
      resourceExternalId: organisation,
      role: ROLE_APPLICATION,
    });
  }

  if (cles && cles.length > 0 && cles.every((cle) => cle.expires_at === undefined)) {
    erreurs.push({
      scope: "clés d'API",
      message: `aucune des ${cles.length} clés lues ne porte expires_at, la forme de la réponse a changé et toutes passeraient pour des clés sans date d'expiration`,
    });
  }

  if (
    groupes &&
    groupes.length > 0 &&
    groupes.every((groupe) => groupe.application_ids === undefined)
  ) {
    erreurs.push({
      scope: "groupes",
      message: `aucun des ${groupes.length} groupes lus ne porte application_ids, la forme de la réponse a changé et les applications passeraient pour absentes des groupes`,
    });
  }

  const ressources: ObservedResource[] = [
    { externalId: organisation, label: "Organisation Scaleway", url: CONSOLE_DES_COMPTES },
  ];
  const vus = new Set<string>();

  for (const groupe of groupes ?? []) {
    if (groupe.managed === true) {
      continue;
    }
    if (vus.has(groupe.id)) {
      erreurs.push({ scope: "groupes", itemRef: groupe.id, message: "groupe rendu deux fois" });
      continue;
    }
    vus.add(groupe.id);

    ressources.push({ externalId: groupe.id, label: `Groupe ${groupe.name}` });

    for (const membre of new Set(groupe.user_ids)) {
      if (!comptesConnus.has(membre)) {
        erreurs.push({
          scope: "groupes",
          itemRef: groupe.id,
          message: `le groupe ${groupe.name} cite un compte absent de la liste des comptes`,
        });
        continue;
      }
      acces.push({ identityExternalId: membre, resourceExternalId: groupe.id, role: ROLE_MEMBRE });
    }

    // Sans la liste des applications, chaque citation passerait pour une anomalie du groupe
    // alors que l'échec de lecture est déjà relevé.
    if (!applications) {
      continue;
    }
    for (const membre of new Set(groupe.application_ids)) {
      if (!applicationsConnues.has(membre)) {
        erreurs.push({
          scope: "groupes",
          itemRef: groupe.id,
          message: `le groupe ${groupe.name} cite une application absente de la liste des applications`,
        });
        continue;
      }
      acces.push({ identityExternalId: membre, resourceExternalId: groupe.id, role: ROLE_MEMBRE });
    }
  }

  return { identites, ressources, acces, erreurs };
}

export async function collecter(
  lire: LecteurScaleway,
  lireLeJournal: LecteurDuJournal,
  organisation: string,
): Promise<CollectResult> {
  const comptes = await lireEtValider(lire, "users", compteSchema, "compte");
  const [premierEchec, ...autres] = comptes.erreurs;
  if (!comptes.items) {
    return {
      status: "failed",
      errors: [premierEchec ?? { scope: "comptes", message: "lecture impossible" }, ...autres],
    };
  }

  const erreurs: CollectError[] = [...comptes.erreurs];

  if (comptes.items.length === 0 && comptes.erreurs.length === 0) {
    erreurs.push({
      scope: "comptes",
      message: "aucun compte rendu, alors qu'une organisation a toujours son propriétaire",
    });
  }

  const groupes = await lireEtValider(lire, "groups", groupeSchema, "groupe");
  const applications = await lireEtValider(lire, "applications", applicationSchema, "application");
  const cles = await lireEtValider(lire, "api-keys", cleSchema, "clé d'API");
  const journal = applications.items?.length ? await lireLesCreateurs(lireLeJournal) : undefined;
  erreurs.push(
    ...groupes.erreurs,
    ...applications.erreurs,
    ...cles.erreurs,
    ...(journal?.erreurs ?? []),
  );

  const releve = assembler(organisation, {
    comptes: comptes.items,
    groupes: groupes.items,
    applications: applications.items,
    cles: cles.items,
    createurs: journal?.createurs,
  });
  erreurs.push(...releve.erreurs);

  const payload = {
    itemsSeen: releve.identites.length,
    identities: releve.identites,
    resources: releve.ressources,
    grants: releve.acces,
  };
  const [premiere, ...reste] = erreurs;

  return premiere
    ? { status: "partial", errors: [premiere, ...reste], ...payload }
    : { status: "ok", ...payload };
}

export const CONTRAT_SCALEWAY: ConnectorContract = {
  key: "scaleway",
  label: "Scaleway",
  criticality: "high",
  runbook: RUNBOOK,
  departSansCompte: true,
  accountSlug: ({ handle }) => {
    if (handle.startsWith(PREFIXE_APPLICATION)) {
      return enKebab(handle.slice(PREFIXE_APPLICATION.length));
    }
    return handle.includes("@") ? fragmentDAdresse(handle) : "";
  },
  libelleDuRole: nommerLesRoles({
    [ROLE_PROPRIETAIRE]: "Propriétaire",
    [ROLE_MEMBRE]: "Membre",
    [ROLE_APPLICATION]: "Application",
  }),
  credentials: [
    {
      id: CREDENTIAL,
      source: "env",
      scopeNote:
        "Clé API d'une application IAM. Elle lit les comptes, les groupes, les applications, les clés d'API et le journal d'audit de l'organisation.",
      nominative: false,
    },
  ],
  capabilities: {
    list: [{ requires: [CREDENTIAL], tier: "auto", runbook: RUNBOOK_LECTURE }],
    revoke: [{ requires: [], tier: "manual", runbook: RUNBOOK }],
  },
  // Rien ne s'octroie par ce connecteur : un profil qui le viserait n'a aucune portée à
  // décrire. Strict quand même, comme l'exige le contrat.
  scopeSchema: z.strictObject({}),
};

function sonder(): CredentialProbe {
  const variables: readonly (readonly [string, string | undefined])[] = [
    ["SCALEWAY_API_SECRET_KEY", env.SCALEWAY_API_SECRET_KEY],
    ["SCALEWAY_ORGANIZATION_ID", env.SCALEWAY_ORGANIZATION_ID],
  ];
  const manquantes = variables.filter(([, valeur]) => !valeur).map(([nom]) => nom);

  return {
    id: CREDENTIAL,
    available: manquantes.length === 0,
    ...(manquantes.length === 0
      ? {}
      : {
          unavailableReason: `${manquantes.join(" et ")} ${manquantes.length > 1 ? "absentes" : "absente"} de l'environnement`,
        }),
    checkedAt: new Date(),
  };
}

/**
 * L'étape des applications qu'un opérateur a rattachées à la personne. Une application ne
 * figure jamais dans la liste des comptes : fondue dans l'étape du compte, elle se
 * pointerait faite alors que ses clés ouvrent encore.
 */
function planifierLesApplications(
  username: string,
  applications: readonly string[],
): readonly PlannedStep[] {
  if (applications.length === 0) {
    return [];
  }
  const noms = applications.join(", ");
  const plusieurs = applications.length > 1;
  const titre = `Traiter ${plusieurs ? "les applications" : "l'application"} Scaleway de ${username}`;

  return [
    {
      systemKey: "scaleway",
      capability: "revoke",
      tier: "manual",
      action: ACTION_RETRAIT_APPLICATIONS,
      label: `${titre} (${noms})`,
      params: { username },
      riskLevel: "high",
      expectedState: { applications: false },
      idempotencyKey: `scaleway:revoke-applications:${username}`,
      manual: {
        title: titre,
        runbook: RUNBOOK_APPLICATIONS,
        doneWhen: `Pour ${noms}, l'application est supprimée ou ses clés d'API sont remplacées.`,
      },
    },
  ];
}

export const scaleway: Connector = {
  contract: CONTRAT_SCALEWAY,

  probe: () => Promise.resolve([sonder()]),

  list: (): Promise<CollectResult> => {
    const secret = env.SCALEWAY_API_SECRET_KEY;
    const organisation = env.SCALEWAY_ORGANIZATION_ID;
    if (!secret || !organisation) {
      return Promise.resolve({
        status: "failed",
        errors: [{ scope: "configuration", message: sonder().unavailableReason ?? "clé absente" }],
      });
    }
    return collecter(
      avecReprise(lecteurDistant(secret, organisation)),
      avecReprise(journalDistant(secret, organisation)),
      organisation,
    );
  },

  // Aucun octroi dans ce lot, et le retrait reste à la main.
  plan: (intent) => {
    if (intent.kind !== "revoke" || intent.subject.kind !== "person") {
      return Promise.resolve([]);
    }
    const { subject } = intent;
    const acces = subject.acces ?? [];
    const applications = new Map(
      acces.flatMap(({ identityExternalId, identityHandle }) =>
        identityHandle?.startsWith(PREFIXE_APPLICATION)
          ? [[identityExternalId, identityHandle.slice(PREFIXE_APPLICATION.length)] as const]
          : [],
      ),
    );

    return Promise.resolve([
      ...planifierRetraitManuel(
        {
          ...intent,
          subject: {
            ...subject,
            acces: acces.filter(({ identityExternalId }) => !applications.has(identityExternalId)),
          },
        },
        {
          systemKey: "scaleway",
          action: ACTION_RETRAIT,
          lieu: "de l'organisation Scaleway",
          liste: "la liste des comptes de l'organisation",
          runbook: RUNBOOK,
          riskLevel: "high",
          deeplink: CONSOLE_DES_COMPTES,
        },
      ),
      ...planifierLesApplications(subject.username, [...applications.values()]),
    ]);
  },
};
