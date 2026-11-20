import { z } from "zod";
import { fragmentDAdresse } from "@/core/compte-de-service";
import type {
  CollectError,
  CollectResult,
  Connector,
  ConnectorContract,
  ObservedResource,
} from "@/core/connector";
import { lireChaque } from "@/core/lecture";
import { env } from "@/lib/env";

const HOTE = "https://api.monservicesecurise.cyber.gouv.fr";

const CREDENTIAL = "monservicesecurise:api";

const RUNBOOK =
  "Ouvrir le service dans MonServiceSécurisé et gérer ses contributeurs depuis sa page. L'API publique est en lecture seule, elle n'ajoute ni ne retire aucun contributeur.";

const RUNBOOK_LECTURE =
  "Vérifier que la clé d'API du référent répond encore. Une nouvelle se demande depuis son compte MonServiceSécurisé, et la collecte se relance par « pnpm sync ».";

/** Large pour une seule réponse, court devant une nuit de collecte bloquée. */
const DELAI_MS = 15_000;

/** L'attente avant de retenter une lecture qui a échoué pour une cause passagère. */
const ESPACEMENT_MS = 2_000;

/**
 * Au-delà, un quota dépassé ne se rattrape pas dans la collecte de la nuit : attendre
 * davantage la retarderait tout entière pour un système parmi d'autres.
 */
const ATTENTE_MAX_MS = 60_000;

/**
 * Calé sur ce que le connecteur lit, et rien de plus : l'identifiant et le nom font la
 * ressource. `organisationResponsable`, `nombreContributeurs` et `besoinsSecurite` ne sont
 * pas déclarés, si bien qu'un changement de leur forme n'écarte aucun service.
 */
const serviceSchema = z.object({
  id: z.string().min(1),
  nom: z.string().min(1),
});

type Service = z.infer<typeof serviceSchema>;

/** `donnees` reste en `unknown` pour que chaque service soit trié séparément. */
const enveloppeSchema = z.object({ donnees: z.array(z.unknown()) });

/**
 * La lecture distante, séparée de l'assemblage : ce qui appelle le réseau d'un côté, ce
 * qui décide de l'autre, faute de quoi le connecteur ne se teste pas sans clé.
 */
export type LecteurMss = () => Promise<unknown>;

export type Pause = (ms: number) => Promise<void>;

/** Une lecture qui n'a pas abouti, le statut qui dit si elle peut aboutir plus tard, et l'attente demandée. */
export class ErreurDeLecture extends Error {
  readonly statut: number;
  readonly attenteMs: number | undefined;

  constructor(texte: string, statut: number, attenteMs?: number) {
    super(texte);
    this.name = "ErreurDeLecture";
    this.statut = statut;
    this.attenteMs = attenteMs;
  }
}

const attendre: Pause = (ms) => new Promise((resoudre) => setTimeout(resoudre, ms));

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * `Retry-After` s'écrit en secondes ou en date HTTP, et la documentation ne dit pas
 * laquelle des deux formes l'API emploie.
 */
export function lireRetryAfter(valeur: string | null, maintenant: number): number | undefined {
  if (valeur === null || valeur.trim() === "") {
    return undefined;
  }
  const secondes = Number(valeur);
  if (Number.isFinite(secondes)) {
    return Math.max(0, secondes * 1000);
  }
  const date = Date.parse(valeur);
  return Number.isNaN(date) ? undefined : Math.max(0, date - maintenant);
}

/**
 * Une lecture qui a échoué pour une cause passagère est retentée une fois, et une seule.
 * Sont passagers un abandon, un délai dépassé, une panne du serveur, et un quota dépassé
 * dont l'attente demandée tient sous `ATTENTE_MAX_MS`. Une clé refusée se refuserait à
 * l'identique au second essai.
 */
export function avecReprise(lire: LecteurMss, pause: Pause = attendre): LecteurMss {
  return async () => {
    try {
      return await lire();
    } catch (cause: unknown) {
      const attente = attenteAvantReprise(cause);
      if (attente === undefined) {
        throw cause;
      }
      await pause(attente);
      return lire();
    }
  };
}

function attenteAvantReprise(cause: unknown): number | undefined {
  if (cause instanceof ErreurDeLecture) {
    if (cause.statut === 429) {
      const attente = cause.attenteMs ?? ESPACEMENT_MS;
      return attente <= ATTENTE_MAX_MS ? attente : undefined;
    }
    return cause.statut === 408 || cause.statut >= 500 ? ESPACEMENT_MS : undefined;
  }
  return cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError")
    ? ESPACEMENT_MS
    : undefined;
}

const erreurSchema = z.object({ erreur: z.string().min(1) });

async function lireTout(): Promise<unknown> {
  const cle = env.MSS_API_KEY;
  if (!cle) {
    throw new Error("aucune clé d'API configurée");
  }

  const reponse = await fetch(`${HOTE}/v1/services`, {
    headers: { authorization: `Bearer ${cle}`, accept: "application/json" },
    // `fetch` n'a aucun délai par défaut : une réponse qui ne vient jamais gèlerait la
    // collecte entière, qui tourne la nuit sans personne pour la relancer.
    signal: AbortSignal.timeout(DELAI_MS),
  });

  if (!reponse.ok) {
    // Le code d'erreur de l'API est stable et dit la cause mieux que le statut seul :
    // `CLE_API_INVALIDE` désigne une clé révoquée là où 401 ne dit que « refusé ».
    const corps = erreurSchema.safeParse(await reponse.json().catch(() => null));
    const cause = corps.success ? corps.data.erreur : reponse.statusText;
    throw new ErreurDeLecture(
      `${reponse.status} ${cause}`,
      reponse.status,
      lireRetryAfter(reponse.headers.get("retry-after"), Date.now()),
    );
  }

  return reponse.json();
}

function partielOuComplet(
  erreurs: readonly CollectError[],
  services: readonly Service[],
): CollectResult {
  const resources: ObservedResource[] = services.map((service) => ({
    externalId: service.id,
    label: service.nom,
  }));
  const payload = { itemsSeen: services.length, identities: [], resources, grants: [] };
  const [premiere, ...reste] = erreurs;

  return premiere
    ? { status: "partial", errors: [premiere, ...reste], ...payload }
    : { status: "ok", ...payload };
}

/**
 * Un service devient une ressource, et rien d'autre : l'API publique ne dit pas qui y
 * contribue, seulement combien. Aucune identité et aucun accès ne sont donc rendus, et
 * le contrat le déclare sous `accesNonLus` pour qu'aucun écran ne lise ce vide comme un
 * service sans contributeur.
 */
export async function collecter(lire: LecteurMss): Promise<CollectResult> {
  let brut: unknown;
  try {
    brut = await lire();
  } catch (cause: unknown) {
    return { status: "failed", errors: [{ scope: "services", message: message(cause) }] };
  }

  const enveloppe = enveloppeSchema.safeParse(brut);
  if (!enveloppe.success) {
    return {
      status: "failed",
      errors: [
        {
          scope: "services",
          message: `réponse illisible (${enveloppe.error.issues.map((issue) => issue.message).join(", ")})`,
        },
      ],
    };
  }

  const lus = lireChaque(enveloppe.data.donnees, serviceSchema, "service");
  const erreurs: CollectError[] = lus.erreurs.map((texte) => ({
    scope: "service",
    message: texte,
  }));

  const vus = new Set<string>();
  const services: Service[] = [];
  for (const service of lus.items) {
    if (vus.has(service.id)) {
      erreurs.push({ scope: "services", itemRef: service.id, message: "service rendu deux fois" });
      continue;
    }
    vus.add(service.id);
    services.push(service);
  }

  if (enveloppe.data.donnees.length === 0) {
    erreurs.push({
      scope: "services",
      message:
        "aucun service rendu, un inventaire vide ne se distinguant pas d'une clé qui a perdu ses droits",
    });
  }

  return partielOuComplet(erreurs, services);
}

export const CONTRAT_MONSERVICESECURISE: ConnectorContract = {
  key: "monservicesecurise",
  label: "MonServiceSécurisé",
  criticality: "medium",
  runbook: RUNBOOK,
  /**
   * Aucun compte n'est collecté aujourd'hui. Le jour où l'API rendra ses contributeurs,
   * ce sera par leur adresse, comme dans l'application.
   */
  accountSlug: ({ handle }) => (handle.includes("@") ? fragmentDAdresse(handle) : ""),
  accesNonLus:
    "La liste des contributeurs n'est pas lisible par l'API. Consultez-la dans MonServiceSécurisé, sur la page de chaque service.",
  credentials: [
    {
      id: CREDENTIAL,
      source: "env",
      scopeNote:
        "Clé d'API personnelle du référent des services de l'ADEME, en lecture seule. Elle voit tous les services dont il est contributeur.",
      // La clé se demande depuis un compte de personne physique et n'en voit que les
      // services : elle meurt avec ce compte, ou avec son retrait d'un service.
      nominative: true,
    },
  ],
  capabilities: {
    list: [{ requires: [CREDENTIAL], tier: "auto", runbook: RUNBOOK_LECTURE }],
  },
  // Rien ne s'octroie par ce connecteur : un profil qui le viserait n'a aucune portée à
  // décrire. Strict quand même, comme l'exige le contrat.
  scopeSchema: z.strictObject({}),
};

export const monservicesecurise: Connector = {
  contract: CONTRAT_MONSERVICESECURISE,

  probe: () =>
    Promise.resolve([
      {
        id: CREDENTIAL,
        available: Boolean(env.MSS_API_KEY),
        ...(env.MSS_API_KEY ? {} : { unavailableReason: "MSS_API_KEY absente de l'environnement" }),
        checkedAt: new Date(),
      },
    ]),

  list: (): Promise<CollectResult> => collecter(avecReprise(lireTout)),

  // Ni octroi ni retrait : l'API est en lecture seule, et le contrat n'en déclare aucun.
  plan: () => Promise.resolve([]),
};
