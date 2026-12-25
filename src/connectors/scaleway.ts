import { z } from "zod";
import { fragmentDAdresse } from "@/core/compte-de-service";
import {
  type CollectError,
  type CollectResult,
  type Connector,
  type ConnectorContract,
  type CredentialProbe,
  nommerLesRoles,
  type ObservedGrant,
  type ObservedIdentity,
  type ObservedResource,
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
  "Vérifier que la clé API répond encore et qu'elle porte toujours les droits de lecture des comptes et des groupes de l'organisation. La collecte se relance par « pnpm sync ».";

const ACTION_RETRAIT = "retirer-de-l-organisation";

/** Large pour une seule réponse, court devant une nuit de collecte bloquée. */
const DELAI_MS = 15_000;

/** L'attente avant de retenter une lecture qui a échoué pour une cause passagère. */
const ESPACEMENT_MS = 2_000;

/** Le plafond que l'API accepte. */
const TAILLE_DE_PAGE = 100;

/** Dix mille comptes : au-delà, la boucle tourne sur une réponse qui ne finit pas. */
const PAGES_MAX = 100;

const ROLE_PROPRIETAIRE = "owner";
const ROLE_MEMBRE = "member";

export type ListeScaleway = "users" | "groups";

/**
 * La lecture distante, séparée de l'assemblage : ce qui appelle le réseau d'un côté, ce
 * qui décide de l'autre, faute de quoi le connecteur ne se teste pas sans clé.
 */
export type LecteurScaleway = (liste: ListeScaleway, page: number) => Promise<unknown>;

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
export function avecReprise(lire: LecteurScaleway, pause: Pause = attendre): LecteurScaleway {
  return async (liste, page) => {
    try {
      return await lire(liste, page);
    } catch (cause: unknown) {
      if (!passagere(cause)) {
        throw cause;
      }
      await pause(ESPACEMENT_MS);
      return lire(liste, page);
    }
  };
}

const erreurSchema = z.object({ message: z.string().min(1) });

function lecteurDistant(secret: string, organisation: string): LecteurScaleway {
  return async (liste, page) => {
    const url = new URL(`/iam/v1alpha1/${liste}`, HOTE);
    url.searchParams.set("organization_id", organisation);
    url.searchParams.set("page", String(page));
    url.searchParams.set("page_size", String(TAILLE_DE_PAGE));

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

    return reponse.json();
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
  managed: z.boolean().optional(),
});

export type Compte = z.infer<typeof compteSchema>;
export type Groupe = z.infer<typeof groupeSchema>;

const ENVELOPPES = {
  users: z.object({ users: z.array(z.unknown()), total_count: z.number().int().nonnegative() }),
  groups: z.object({ groups: z.array(z.unknown()), total_count: z.number().int().nonnegative() }),
} as const;

const NOM_DE_LA_LISTE: Record<ListeScaleway, string> = { users: "comptes", groups: "groupes" };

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

    const lot = "users" in enveloppe.data ? enveloppe.data.users : enveloppe.data.groups;
    annonce = enveloppe.data.total_count;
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

const ETAT_VERROUILLE = [{ label: "État du compte", value: "verrouillé" }] as const;

/**
 * Chaque compte porte un accès à l'organisation, de rôle `owner` ou `member`, et chaque
 * appartenance à un groupe un accès à ce groupe. Ce qu'un groupe donne n'est pas lu : son
 * nom dit le type d'accès.
 *
 * Les groupes que Scaleway gère lui-même sont écartés : leur appartenance est implicite et
 * jamais listée, si bien qu'ils se liraient vides. L'appartenance d'une application IAM à
 * un groupe est ignorée, ce relevé ne portant que sur les personnes.
 *
 * `groupes` vaut `undefined` quand leur lecture a échoué. Les accès à l'organisation restent
 * relevés, et le passage, partiel, garde les appartenances à leur dernier état constaté.
 */
export function assembler(
  organisation: string,
  comptes: readonly Compte[],
  groupes: readonly Groupe[] | undefined,
): {
  identites: ObservedIdentity[];
  ressources: ObservedResource[];
  acces: ObservedGrant[];
  erreurs: CollectError[];
} {
  const erreurs: CollectError[] = [];
  const identites: ObservedIdentity[] = [];
  const acces: ObservedGrant[] = [];
  const connus = new Set<string>();

  for (const compte of comptes) {
    if (connus.has(compte.id)) {
      erreurs.push({ scope: "comptes", itemRef: compte.id, message: "compte rendu deux fois" });
      continue;
    }
    connus.add(compte.id);

    identites.push({
      externalId: compte.id,
      idKind: "opaque",
      handle: compte.email,
      emails: [compte.email],
      // Une information du compte et non un rôle : verrouiller puis déverrouiller ferait
      // sinon disparaître puis réapparaître l'accès, comme une coupure suivie d'un octroi.
      ...(compte.locked === true ? { details: ETAT_VERROUILLE } : {}),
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
      if (!connus.has(membre)) {
        erreurs.push({
          scope: "groupes",
          itemRef: groupe.id,
          message: `le groupe ${groupe.name} cite un compte absent de la liste des comptes`,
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
  organisation: string,
): Promise<CollectResult> {
  const comptesLus = await lireLaListe(lire, "users");
  if ("echec" in comptesLus) {
    return { status: "failed", errors: [comptesLus.echec] };
  }

  const erreurs: CollectError[] = [...comptesLus.erreurs];

  const comptes = lireChaque(comptesLus.elements, compteSchema, "compte");
  erreurs.push(...comptes.erreurs.map((texte) => ({ scope: "comptes", message: texte })));

  if (comptesLus.elements.length === 0) {
    erreurs.push({
      scope: "comptes",
      message: "aucun compte rendu, alors qu'une organisation a toujours son propriétaire",
    });
  }

  const groupesLus = await lireLaListe(lire, "groups");
  let groupes: Groupe[] | undefined;
  if ("echec" in groupesLus) {
    erreurs.push(groupesLus.echec);
  } else {
    erreurs.push(...groupesLus.erreurs);
    const lus = lireChaque(groupesLus.elements, groupeSchema, "groupe");
    erreurs.push(...lus.erreurs.map((texte) => ({ scope: "groupes", message: texte })));
    groupes = lus.items;
  }

  const releve = assembler(organisation, comptes.items, groupes);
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
  accountSlug: ({ handle }) => (handle.includes("@") ? fragmentDAdresse(handle) : ""),
  libelleDuRole: nommerLesRoles({ [ROLE_PROPRIETAIRE]: "Propriétaire", [ROLE_MEMBRE]: "Membre" }),
  credentials: [
    {
      id: CREDENTIAL,
      source: "env",
      scopeNote:
        "Clé API personnelle. Elle lit les comptes et les groupes de l'organisation, et porte aussi les autres droits de son titulaire.",
      nominative: true,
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
    return collecter(avecReprise(lecteurDistant(secret, organisation)), organisation);
  },

  // Aucun octroi dans ce lot, et le retrait reste à la main.
  plan: (intent) =>
    Promise.resolve(
      planifierRetraitManuel(intent, {
        systemKey: "scaleway",
        action: ACTION_RETRAIT,
        lieu: "de l'organisation Scaleway",
        liste: "la liste des comptes de l'organisation",
        runbook: RUNBOOK,
        riskLevel: "high",
        deeplink: CONSOLE_DES_COMPTES,
      }),
    ),
};
