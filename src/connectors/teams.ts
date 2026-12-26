import { z } from "zod";
import { enKebab, fragmentDAdresse } from "@/core/compte-de-service";
import type {
  CollectError,
  CollectResult,
  Connector,
  ConnectorContract,
  CredentialProbe,
  NonEmptyArray,
  ObservedGrant,
  ObservedIdentity,
  ObservedResource,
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
import { enAttente, nommerLesRolesEtLeurAttente } from "./roles-en-attente";

const CREDENTIAL = "teams-o365:bot";

/**
 * La forme du relevé que ce connecteur sait lire. Le bot l'incrémente à chaque rupture, et
 * une autre version ne se lit pas : conclure sur une forme inconnue daterait des départs.
 */
export const VERSION_DU_RELEVE = 2;

const RUNBOOK =
  "Ouvrir l'équipe dans Teams, puis « Gérer l'équipe », et retirer la personne de la liste des membres. Son compte reste dans l'annuaire, et sa désactivation se demande aux responsables techniques.";

const ACTION_RETRAIT = "retirer-de-l-equipe";

const RUNBOOK_LECTURE =
  "Vérifier que TEAMS_BOT_URL répond, que le jeton figure encore parmi les appelants du bot, et que sa page d'administration indique que le bot lit toujours Teams. La collecte se relance par « pnpm sync ».";

/**
 * La lecture distante, séparée de l'assemblage : ce qui appelle le réseau d'un côté, ce
 * qui décide de l'autre, faute de quoi le connecteur ne se teste pas sans jeton.
 */
export type LecteurTeams = () => Promise<unknown>;

function lecteurDistant(base: string, jeton: string): LecteurTeams {
  return () =>
    lireJson(adresseSous(base, "/account-manager/snapshot"), {
      headers: { authorization: `Bearer ${jeton}` },
    });
}

const versionSchema = z.object({ schemaVersion: z.number().int() });

const erreurSchema = z.object({ scope: z.string().min(1), message: z.string().min(1) });

const releveSchema = z.object({
  status: z.enum(["ok", "partial", "failed"]),
  errors: z.array(erreurSchema),
  identities: z.array(z.unknown()),
  resources: z.array(z.unknown()),
  grants: z.array(z.unknown()),
  totals: z.array(z.object({ teamId: z.string().min(1), members: z.number().int().nonnegative() })),
});

const identiteSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().nullable(),
  emails: z.array(z.string().min(1)),
});

const ressourceSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  displayName: z.string().min(1),
});

const accesSchema = z.object({
  identity: z.string().min(1),
  resource: z.string().min(1),
  role: z.string().min(1),
  state: z.enum(["present", "pending"]),
});

type Releve = z.infer<typeof releveSchema>;

/**
 * Le bot rend l'équipe, ses canaux standards, ses membres et les invités qui n'ont pas
 * encore accepté. Seule l'équipe devient une ressource : un canal standard est ouvert à
 * tous ses membres et ne porte aucun accès à lui.
 *
 * Le bot annonce le nombre de membres de l'équipe. Un relevé qui n'en rend pas autant ne
 * passe pas pour complet.
 */
export function assembler(releve: Releve): {
  identites: ObservedIdentity[];
  ressources: ObservedResource[];
  acces: ObservedGrant[];
  erreurs: CollectError[];
} {
  const erreurs: CollectError[] = [];
  const identites: ObservedIdentity[] = [];
  const ressources: ObservedResource[] = [];
  const acces: ObservedGrant[] = [];

  const lus = lireChaque(releve.identities, identiteSchema, "membre");
  erreurs.push(...lus.erreurs.map((texte) => ({ scope: "membres", message: texte })));

  const connus = new Set<string>();
  for (const identite of lus.items) {
    if (connus.has(identite.id)) {
      erreurs.push({ scope: "membres", itemRef: identite.id, message: "membre rendu deux fois" });
      continue;
    }
    connus.add(identite.id);

    const [adresse] = identite.emails;
    identites.push({
      externalId: identite.id,
      idKind: "opaque",
      handle: adresse ?? identite.displayName ?? identite.id,
      ...(identite.emails.length > 0 ? { emails: identite.emails } : {}),
    });
  }

  const lues = lireChaque(releve.resources, ressourceSchema, "ressource");
  erreurs.push(...lues.erreurs.map((texte) => ({ scope: "équipes", message: texte })));

  const equipes = new Set<string>();
  for (const ressource of lues.items) {
    if (ressource.kind !== "team" || equipes.has(ressource.id)) {
      continue;
    }
    equipes.add(ressource.id);
    ressources.push({ externalId: ressource.id, label: `Équipe ${ressource.displayName}` });
  }

  const droits = lireChaque(releve.grants, accesSchema, "accès");
  erreurs.push(...droits.erreurs.map((texte) => ({ scope: "accès", message: texte })));

  const presents = new Map<string, number>();
  for (const droit of droits.items) {
    if (!connus.has(droit.identity) || !equipes.has(droit.resource)) {
      erreurs.push({
        scope: "accès",
        itemRef: droit.identity,
        message: "accès à une équipe ou d'un membre que le relevé ne rend pas",
      });
      continue;
    }
    if (droit.state === "present") {
      presents.set(droit.resource, (presents.get(droit.resource) ?? 0) + 1);
    }
    acces.push({
      identityExternalId: droit.identity,
      resourceExternalId: droit.resource,
      // Un invité qui n'a pas accepté n'ouvre encore rien, et rien ne le referme non plus.
      role: droit.state === "pending" ? enAttente(droit.role) : droit.role,
    });
  }

  for (const { teamId, members } of releve.totals) {
    const rendus = presents.get(teamId) ?? 0;
    if (rendus !== members) {
      erreurs.push({
        scope: "membres",
        itemRef: teamId,
        message: `${rendus} lus pour ${members} annoncés, la lecture n'est pas complète`,
      });
    }
  }

  if (identites.length === 0) {
    erreurs.push({
      scope: "membres",
      message: "aucun membre rendu, alors qu'une équipe garde toujours un propriétaire",
    });
  }

  return { identites, ressources, acces, erreurs };
}

const echec = (...erreurs: NonEmptyArray<CollectError>): CollectResult => ({
  status: "failed",
  errors: erreurs,
});

export async function collecter(lire: LecteurTeams): Promise<CollectResult> {
  let brut: unknown;
  try {
    brut = await lire();
  } catch (cause: unknown) {
    return echec({ scope: "relevé", message: messageDe(cause) });
  }

  const version = versionSchema.safeParse(brut);
  if (!version.success) {
    return echec({ scope: "relevé", message: "réponse illisible, sans version de relevé" });
  }
  if (version.data.schemaVersion !== VERSION_DU_RELEVE) {
    return echec({
      scope: "relevé",
      message: `le bot rend la version ${version.data.schemaVersion} de son relevé, ce connecteur lit la version ${VERSION_DU_RELEVE}`,
    });
  }

  const lu = releveSchema.safeParse(brut);
  if (!lu.success) {
    return echec({ scope: "relevé", message: "réponse illisible, le relevé n'a pas sa forme" });
  }
  const releve = lu.data;

  const [premiereDuBot, ...resteDuBot] = releve.errors;
  if (releve.status === "failed") {
    return echec(
      premiereDuBot ?? { scope: "relevé", message: "le bot n'a pas pu lire l'équipe" },
      ...resteDuBot,
    );
  }

  // Ce que le bot n'a pas pu lire en entier se transmet tel quel : le passage ne se dira
  // pas complet, donc il ne datera aucune disparition.
  const erreurs: CollectError[] = [...releve.errors];
  if (releve.status === "partial" && erreurs.length === 0) {
    erreurs.push({ scope: "relevé", message: "le bot dit son relevé partiel sans dire pourquoi" });
  }

  const assemble = assembler(releve);
  erreurs.push(...assemble.erreurs);

  const payload = {
    itemsSeen: assemble.identites.length,
    identities: assemble.identites,
    resources: assemble.ressources,
    grants: assemble.acces,
  };
  const [premiere, ...reste] = erreurs;

  return premiere
    ? { status: "partial", errors: [premiere, ...reste], ...payload }
    : { status: "ok", ...payload };
}

export const CONTRAT_TEAMS: ConnectorContract = {
  key: "teams-o365",
  label: "Teams",
  criticality: "medium",
  runbook: RUNBOOK,
  departSansCompte: true,
  // Le bot rend une adresse quand l'annuaire en donne une, sinon un nom d'affichage, sinon
  // l'identifiant du compte, qui ne nomme personne.
  accountSlug: ({ handle, externalId }) => {
    if (handle.includes("@")) {
      return fragmentDAdresse(handle);
    }
    return handle === externalId ? "" : enKebab(handle);
  },
  libelleDuRole: nommerLesRolesEtLeurAttente({
    owner: "Propriétaire",
    member: "Membre",
    guest: "Invité",
  }),
  credentials: [
    {
      id: CREDENTIAL,
      source: "env",
      scopeNote:
        "Jeton d'appelant du bot Teams de l'incubateur, créé avec les droits nécessaires. Il lit le relevé de l'équipe, et le bot seul détient l'accès à Microsoft.",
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
    ["TEAMS_BOT_URL", env.TEAMS_BOT_URL],
    ["TEAMS_BOT_TOKEN", env.TEAMS_BOT_TOKEN],
  ]);

  return {
    id: CREDENTIAL,
    available: raison === undefined,
    ...(raison === undefined ? {} : { unavailableReason: raison }),
    checkedAt: new Date(),
  };
}

export const teams: Connector = {
  contract: CONTRAT_TEAMS,

  probe: () => Promise.resolve([sonder()]),

  list: (): Promise<CollectResult> => {
    const base = env.TEAMS_BOT_URL;
    const jeton = env.TEAMS_BOT_TOKEN;
    if (!base || !jeton) {
      return Promise.resolve(
        echec({ scope: "configuration", message: sonder().unavailableReason ?? "jeton absent" }),
      );
    }
    return collecter(avecReprise(lecteurDistant(base, jeton)));
  },

  // Aucun octroi dans ce lot, et le retrait reste à la main, bien que le bot sache le faire.
  plan: (intent) =>
    Promise.resolve(
      planifierRetraitManuel(intent, {
        systemKey: "teams-o365",
        action: ACTION_RETRAIT,
        lieu: "de l'équipe Teams",
        liste: "la liste des membres de l'équipe",
        runbook: RUNBOOK,
        riskLevel: "medium",
      }),
    ),
};
