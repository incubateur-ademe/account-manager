import { z } from "zod";
import { enKebab, fragmentDAdresse } from "@/core/compte-de-service";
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

import {
  adresseSous,
  avecReprise,
  lireJson,
  messageDe,
  variablesManquantes,
} from "./lecture-distante";
import { planifierRetraitManuel } from "./retrait-manuel";

const CREDENTIAL = "grafana:api";

const RUNBOOK =
  "Ouvrir la liste des utilisateurs de l'organisation dans Grafana, puis retirer le compte de la personne. Ses appartenances aux équipes partent avec lui.";

const RUNBOOK_LECTURE =
  "Vérifier que GRAFANA_URL répond et que le jeton du compte de service lit encore les utilisateurs et les équipes de l'organisation. La collecte se relance par « pnpm sync ».";

const ACTION_RETRAIT = "retirer-de-l-organisation";

const TAILLE_DE_PAGE = 100;

/** Dix mille équipes : au-delà, la boucle tourne sur une réponse qui ne finit pas. */
const PAGES_MAX = 100;

/** Le rôle d'administration, sous le nom que le socle compte. Grafana l'écrit « Admin ». */
const ROLE_ADMIN = "admin";
const ROLE_MEMBRE = "member";

export type LectureGrafana =
  | { quoi: "comptes" }
  | { quoi: "equipes"; page: number }
  | { quoi: "membres"; equipe: number };

/**
 * La lecture distante, séparée de l'assemblage : ce qui appelle le réseau d'un côté, ce
 * qui décide de l'autre, faute de quoi le connecteur ne se teste pas sans jeton.
 */
export type LecteurGrafana = (lecture: LectureGrafana) => Promise<unknown>;

function chemin(lecture: LectureGrafana): string {
  switch (lecture.quoi) {
    case "comptes":
      return "/api/org/users";
    case "equipes":
      return `/api/teams/search?perpage=${TAILLE_DE_PAGE}&page=${lecture.page}`;
    case "membres":
      return `/api/teams/${lecture.equipe}/members`;
  }
}

function lecteurDistant(base: string, jeton: string): LecteurGrafana {
  return (lecture) =>
    lireJson(adresseSous(base, chemin(lecture)), {
      headers: { authorization: `Bearer ${jeton}` },
    });
}

/**
 * Calé sur ce que le connecteur lit. `isDisabled` est rendu par l'instance sans que la
 * documentation de l'API le décrive, d'où facultatif : un compte ne s'écarte pas pour lui.
 */
const compteSchema = z.object({
  orgId: z.number().int(),
  userId: z.number().int(),
  login: z.string().min(1),
  email: z.string(),
  role: z.string().min(1),
  isDisabled: z.boolean().optional(),
});

const equipeSchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
});

const membreSchema = z.object({ userId: z.number().int() });

const pageDEquipesSchema = z.object({
  totalCount: z.number().int().nonnegative(),
  teams: z.array(z.unknown()),
});

export type Compte = z.infer<typeof compteSchema>;
export type Equipe = z.infer<typeof equipeSchema>;

type EquipesLues = { elements: unknown[]; erreurs: CollectError[] } | { echec: CollectError };

/**
 * Enchaîne les pages jusqu'au total annoncé. C'est ce qui prouve que la liste est complète :
 * une lecture qui n'y arrive pas rend une erreur unitaire, donc un passage qui ne date
 * aucune disparition.
 */
async function lireLesEquipes(lire: LecteurGrafana): Promise<EquipesLues> {
  const scope = "équipes";
  const elements: unknown[] = [];
  let annonce = 0;

  for (let page = 1; page <= PAGES_MAX; page++) {
    let brut: unknown;
    try {
      brut = await lire({ quoi: "equipes", page });
    } catch (cause: unknown) {
      return { echec: { scope, message: messageDe(cause) } };
    }

    const lue = pageDEquipesSchema.safeParse(brut);
    if (!lue.success) {
      return { echec: { scope, message: "réponse illisible, sans liste ou sans total annoncé" } };
    }

    annonce = lue.data.totalCount;
    elements.push(...lue.data.teams);

    if (lue.data.teams.length === 0 || elements.length >= annonce) {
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
              message: `${elements.length} lues pour ${annonce} annoncées, la lecture n'est pas complète`,
            },
          ],
  };
}

const ETAT_DESACTIVE = [{ label: "État du compte", value: "désactivé" }] as const;

const adresseDesComptes = (base: string) => adresseSous(base, "/org/users").toString();

const cleDeLOrganisation = (orgId: number) => `org:${orgId}`;
const cleDeLEquipe = (id: number) => `team:${id}`;

/**
 * Chaque compte porte un accès à l'organisation, sous son rôle, et chaque appartenance à
 * une équipe un accès à cette équipe. Ce qu'une équipe ouvre, dossiers et tableaux de bord,
 * n'est pas lu : son nom dit à qui elle s'adresse.
 *
 * `equipes` vaut `undefined` quand leur lecture a échoué. Les accès à l'organisation restent
 * relevés, et le passage, partiel, garde les appartenances à leur dernier état constaté.
 */
export function assembler(
  base: string,
  comptes: readonly Compte[],
  equipes: readonly { equipe: Equipe; membres: readonly number[] | undefined }[] | undefined,
): {
  identites: ObservedIdentity[];
  ressources: ObservedResource[];
  acces: ObservedGrant[];
  erreurs: CollectError[];
} {
  const erreurs: CollectError[] = [];
  const identites: ObservedIdentity[] = [];
  const ressources: ObservedResource[] = [];
  const acces: ObservedGrant[] = [];
  const connus = new Set<number>();
  const organisations = new Set<number>();

  for (const compte of comptes) {
    const cle = String(compte.userId);
    if (connus.has(compte.userId)) {
      erreurs.push({ scope: "comptes", itemRef: cle, message: "compte rendu deux fois" });
      continue;
    }
    connus.add(compte.userId);

    if (!organisations.has(compte.orgId)) {
      organisations.add(compte.orgId);
      ressources.push({
        externalId: cleDeLOrganisation(compte.orgId),
        label: "Organisation Grafana",
        url: adresseDesComptes(base),
      });
    }

    identites.push({
      externalId: cle,
      idKind: "opaque",
      handle: compte.login,
      ...(compte.email.includes("@") ? { emails: [compte.email] } : {}),
      // Une information du compte et non un rôle : désactiver puis réactiver ferait sinon
      // disparaître puis réapparaître l'accès, comme une coupure suivie d'un octroi.
      ...(compte.isDisabled === true ? { details: ETAT_DESACTIVE } : {}),
    });

    acces.push({
      identityExternalId: cle,
      resourceExternalId: cleDeLOrganisation(compte.orgId),
      role: compte.role === "Admin" ? ROLE_ADMIN : compte.role,
    });
  }

  const vues = new Set<number>();

  for (const { equipe, membres } of equipes ?? []) {
    const cle = cleDeLEquipe(equipe.id);
    if (vues.has(equipe.id)) {
      erreurs.push({ scope: "équipes", itemRef: cle, message: "équipe rendue deux fois" });
      continue;
    }
    vues.add(equipe.id);

    ressources.push({ externalId: cle, label: `Équipe ${equipe.name}` });

    for (const membre of new Set(membres ?? [])) {
      if (!connus.has(membre)) {
        erreurs.push({
          scope: "équipes",
          itemRef: cle,
          message: `l'équipe ${equipe.name} cite un compte absent de la liste des comptes`,
        });
        continue;
      }
      acces.push({
        identityExternalId: String(membre),
        resourceExternalId: cle,
        role: ROLE_MEMBRE,
      });
    }
  }

  return { identites, ressources, acces, erreurs };
}

export async function collecter(lire: LecteurGrafana, base: string): Promise<CollectResult> {
  let brut: unknown;
  try {
    brut = await lire({ quoi: "comptes" });
  } catch (cause: unknown) {
    return { status: "failed", errors: [{ scope: "comptes", message: messageDe(cause) }] };
  }
  if (!Array.isArray(brut)) {
    return {
      status: "failed",
      errors: [{ scope: "comptes", message: "réponse illisible, une liste était attendue" }],
    };
  }

  const erreurs: CollectError[] = [];

  const comptes = lireChaque(brut, compteSchema, "compte");
  erreurs.push(...comptes.erreurs.map((texte) => ({ scope: "comptes", message: texte })));

  if (brut.length === 0) {
    erreurs.push({
      scope: "comptes",
      message: "aucun compte rendu, alors qu'une organisation garde toujours un administrateur",
    });
  }

  const equipesLues = await lireLesEquipes(lire);
  let equipes: { equipe: Equipe; membres: readonly number[] | undefined }[] | undefined;
  if ("echec" in equipesLues) {
    erreurs.push(equipesLues.echec);
  } else {
    erreurs.push(...equipesLues.erreurs);
    const lues = lireChaque(equipesLues.elements, equipeSchema, "équipe");
    erreurs.push(...lues.erreurs.map((texte) => ({ scope: "équipes", message: texte })));

    equipes = [];
    for (const equipe of lues.items) {
      const itemRef = cleDeLEquipe(equipe.id);
      let membres: number[] | undefined;
      try {
        const lus = lireChaque(
          await lire({ quoi: "membres", equipe: equipe.id }),
          membreSchema,
          `membre de l'équipe ${equipe.name}`,
        );
        erreurs.push(
          ...lus.erreurs.map((texte) => ({ scope: "équipes", itemRef, message: texte })),
        );
        membres = lus.items.map(({ userId }) => userId);
      } catch (cause: unknown) {
        erreurs.push({ scope: "équipes", itemRef, message: messageDe(cause) });
      }
      equipes.push({ equipe, membres });
    }
  }

  const releve = assembler(base, comptes.items, equipes);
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

export const CONTRAT_GRAFANA: ConnectorContract = {
  key: "grafana",
  label: "Grafana",
  criticality: "medium",
  runbook: RUNBOOK,
  departSansCompte: true,
  // Un login Grafana est tantôt un identifiant court, tantôt l'adresse de la personne.
  accountSlug: ({ handle }) => (handle.includes("@") ? fragmentDAdresse(handle) : enKebab(handle)),
  libelleDuRole: nommerLesRoles({
    [ROLE_ADMIN]: "Administrateur",
    Editor: "Éditeur",
    Viewer: "Lecteur",
    None: "Aucun rôle",
    [ROLE_MEMBRE]: "Membre",
  }),
  credentials: [
    {
      id: CREDENTIAL,
      source: "env",
      scopeNote:
        "Jeton d'un compte de service, créé avec les droits nécessaires. Il lit les comptes de l'organisation et leurs équipes.",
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
  const raison = variablesManquantes([
    ["GRAFANA_URL", env.GRAFANA_URL],
    ["GRAFANA_TOKEN", env.GRAFANA_TOKEN],
  ]);

  return {
    id: CREDENTIAL,
    available: raison === undefined,
    ...(raison === undefined ? {} : { unavailableReason: raison }),
    checkedAt: new Date(),
  };
}

export const grafana: Connector = {
  contract: CONTRAT_GRAFANA,

  probe: () => Promise.resolve([sonder()]),

  list: (): Promise<CollectResult> => {
    const base = env.GRAFANA_URL;
    const jeton = env.GRAFANA_TOKEN;
    if (!base || !jeton) {
      return Promise.resolve({
        status: "failed",
        errors: [{ scope: "configuration", message: sonder().unavailableReason ?? "jeton absent" }],
      });
    }
    return collecter(avecReprise(lecteurDistant(base, jeton)), base);
  },

  // Aucun octroi dans ce lot, et le retrait reste à la main.
  plan: (intent) => {
    const base = env.GRAFANA_URL;
    return Promise.resolve(
      planifierRetraitManuel(intent, {
        systemKey: "grafana",
        action: ACTION_RETRAIT,
        lieu: "de l'organisation Grafana",
        liste: "la liste des utilisateurs de l'organisation",
        runbook: RUNBOOK,
        riskLevel: "medium",
        ...(base ? { deeplink: adresseDesComptes(base) } : {}),
      }),
    );
  },
};
