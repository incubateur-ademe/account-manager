import { z } from "zod";
import { fragmentDAdresse } from "@/core/compte-de-service";
import type {
  CollectError,
  CollectResult,
  Connector,
  ConnectorContract,
  CredentialProbe,
  ObservedDetail,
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

const CREDENTIAL = "vaultwarden:api";

const RUNBOOK =
  "Ouvrir la console d'administration de l'organisation dans Vaultwarden, puis retirer la personne de la liste des membres. Renouveler ensuite les secrets qu'elle voyait, que son retrait ne change pas.";

const RUNBOOK_LECTURE =
  "Vérifier que VAULTWARDEN_URL répond, que la clé d'API du compte dédié est encore valide et que ce compte est toujours gestionnaire de l'organisation. La collecte se relance par « pnpm sync ».";

const ACTION_RETRAIT = "retirer-de-l-organisation";

/**
 * Fixe, pour que Vaultwarden reconnaisse le même appareil d'une nuit à l'autre : chaque
 * identifiant neuf lui fait envoyer un courriel de nouvelle connexion au compte dédié.
 */
const APPAREIL = {
  device_identifier: "5b0f6f0a-6c1d-4f6e-9a47-acc0a17e0001",
  device_name: "account-manager",
  // Le type que Bitwarden réserve à un client sans interface.
  device_type: "21",
} as const;

const STATUT_REVOQUE = -1;
const STATUT_INVITE = 0;
const STATUT_ACCEPTE = 1;
const STATUT_CONFIRME = 2;

/** Vaultwarden rend le type en nombre. Le gestionnaire sort en 3 ou en 4 selon la route. */
const ROLE_PAR_TYPE: Readonly<Record<number, string>> = {
  0: "owner",
  1: "admin",
  2: "user",
  3: "manager",
  4: "manager",
};

/**
 * La lecture distante, séparée de l'assemblage : ce qui appelle le réseau d'un côté, ce
 * qui décide de l'autre, faute de quoi le connecteur ne se teste pas sans clé.
 */
export type LecteurVaultwarden = () => Promise<unknown>;

const jetonSchema = z.object({ access_token: z.string().min(1) });

const adresseDesMembres = (base: string, organisation: string) =>
  adresseSous(base, `/#/organizations/${organisation}/members`).toString();

/**
 * Vaultwarden ne sert pas l'API publique de Bitwarden : la lecture passe par celle de son
 * client, sous la clé d'API personnelle d'un compte dédié. Cette clé s'échange contre un
 * porteur à chaque lecture, et une collecte n'en fait qu'une.
 */
function lecteurDistant(
  base: string,
  identifiant: string,
  secret: string,
  organisation: string,
): LecteurVaultwarden {
  return async () => {
    const echange = await lireJson(adresseSous(base, "/identity/connect/token"), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        scope: "api",
        client_id: identifiant,
        client_secret: secret,
        ...APPAREIL,
      }),
    });
    const porteur = jetonSchema.parse(echange).access_token;

    return lireJson(adresseSous(base, `/api/organizations/${organisation}/users`), {
      headers: { authorization: `Bearer ${porteur}` },
    });
  };
}

const membreSchema = z.object({
  userId: z.string().min(1),
  email: z.string().min(1),
  status: z.number().int(),
  type: z.number().int(),
  twoFactorEnabled: z.boolean().optional(),
});

const enveloppeSchema = z.object({
  data: z.array(z.unknown()),
  continuationToken: z.string().nullish(),
});

export type Membre = z.infer<typeof membreSchema>;

function detailsDe(membre: Membre): ObservedDetail[] {
  return [
    ...(membre.twoFactorEnabled === undefined
      ? []
      : [
          {
            label: "Double authentification",
            value: membre.twoFactorEnabled ? "activée" : "absente",
          },
        ]),
    // Une information du compte et non un rôle : révoquer puis rétablir ferait sinon
    // disparaître puis réapparaître l'accès, comme une coupure suivie d'un octroi.
    ...(membre.status === STATUT_REVOQUE ? [{ label: "État du compte", value: "révoqué" }] : []),
  ];
}

/**
 * Chaque membre porte un accès à l'organisation, sous son type. Ce qu'il y voit, collections
 * et groupes, n'est pas lu : la question posée est qui a accès au coffre.
 *
 * Une invitation qui n'est pas confirmée ne déchiffre encore rien : son accès porte le
 * préfixe des accès en attente.
 */
export function assembler(
  base: string,
  organisation: string,
  membres: readonly Membre[],
): {
  identites: ObservedIdentity[];
  ressources: ObservedResource[];
  acces: ObservedGrant[];
  erreurs: CollectError[];
} {
  const erreurs: CollectError[] = [];
  const identites: ObservedIdentity[] = [];
  const acces: ObservedGrant[] = [];
  const vus = new Set<string>();

  for (const membre of membres) {
    const role = ROLE_PAR_TYPE[membre.type];
    if (role === undefined) {
      // Rangé sous aucun rôle : un type inconnu pourrait être une administration.
      erreurs.push({
        scope: "membres",
        itemRef: membre.userId,
        message: `type de membre inconnu (${membre.type}), le membre n'est pas relevé`,
      });
      continue;
    }
    if (![STATUT_REVOQUE, STATUT_INVITE, STATUT_ACCEPTE, STATUT_CONFIRME].includes(membre.status)) {
      erreurs.push({
        scope: "membres",
        itemRef: membre.userId,
        message: `statut de membre inconnu (${membre.status}), le membre n'est pas relevé`,
      });
      continue;
    }
    if (vus.has(membre.userId)) {
      erreurs.push({ scope: "membres", itemRef: membre.userId, message: "membre rendu deux fois" });
      continue;
    }
    vus.add(membre.userId);

    const details = detailsDe(membre);
    identites.push({
      externalId: membre.userId,
      idKind: "opaque",
      handle: membre.email,
      emails: [membre.email],
      ...(details.length > 0 ? { details } : {}),
    });

    const attend = membre.status === STATUT_INVITE || membre.status === STATUT_ACCEPTE;
    acces.push({
      identityExternalId: membre.userId,
      resourceExternalId: organisation,
      role: attend ? enAttente(role) : role,
    });
  }

  const ressources: ObservedResource[] = [
    {
      externalId: organisation,
      label: "Organisation Vaultwarden",
      url: adresseDesMembres(base, organisation),
    },
  ];

  return { identites, ressources, acces, erreurs };
}

export async function collecter(
  lire: LecteurVaultwarden,
  base: string,
  organisation: string,
): Promise<CollectResult> {
  let brut: unknown;
  try {
    brut = await lire();
  } catch (cause: unknown) {
    return { status: "failed", errors: [{ scope: "membres", message: messageDe(cause) }] };
  }

  const enveloppe = enveloppeSchema.safeParse(brut);
  if (!enveloppe.success) {
    return {
      status: "failed",
      errors: [{ scope: "membres", message: "réponse illisible, une liste était attendue" }],
    };
  }

  const erreurs: CollectError[] = [];

  // La liste n'annonce aucun total. La seule preuve qu'elle est entière est qu'elle
  // n'annonce pas de suite.
  if (enveloppe.data.continuationToken) {
    erreurs.push({
      scope: "membres",
      message: "la réponse annonce une suite, la lecture n'est pas complète",
    });
  }

  const membres = lireChaque(enveloppe.data.data, membreSchema, "membre");
  erreurs.push(...membres.erreurs.map((texte) => ({ scope: "membres", message: texte })));

  if (enveloppe.data.data.length === 0) {
    erreurs.push({
      scope: "membres",
      message: "aucun membre rendu, alors qu'une organisation garde toujours un propriétaire",
    });
  }

  const releve = assembler(base, organisation, membres.items);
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

export const CONTRAT_VAULTWARDEN: ConnectorContract = {
  key: "vaultwarden",
  label: "Vaultwarden",
  criticality: "high",
  runbook: RUNBOOK,
  departSansCompte: true,
  accountSlug: ({ handle }) => (handle.includes("@") ? fragmentDAdresse(handle) : ""),
  libelleDuRole: nommerLesRolesEtLeurAttente({
    owner: "Propriétaire",
    admin: "Administrateur",
    manager: "Gestionnaire",
    user: "Utilisateur",
  }),
  credentials: [
    {
      id: CREDENTIAL,
      source: "env",
      scopeNote:
        "Clé d'API d'un compte dédié, créée avec les droits nécessaires. Elle lit les membres de l'organisation.",
      nominative: false,
    },
  ],
  capabilities: {
    // L'API lue est celle du client de Vaultwarden, que rien ne documente ni ne versionne.
    list: [{ requires: [CREDENTIAL], tier: "auto", fragile: true, runbook: RUNBOOK_LECTURE }],
    revoke: [{ requires: [], tier: "manual", runbook: RUNBOOK }],
  },
  // Rien ne s'octroie par ce connecteur : un profil qui le viserait n'a aucune portée à
  // décrire. Strict quand même, comme l'exige le contrat.
  scopeSchema: z.strictObject({}),
};

function sonder(): CredentialProbe {
  const raison = variablesManquantes([
    ["VAULTWARDEN_URL", env.VAULTWARDEN_URL],
    ["VAULTWARDEN_CLIENT_ID", env.VAULTWARDEN_CLIENT_ID],
    ["VAULTWARDEN_CLIENT_SECRET", env.VAULTWARDEN_CLIENT_SECRET],
    ["VAULTWARDEN_ORGANIZATION_ID", env.VAULTWARDEN_ORGANIZATION_ID],
  ]);

  return {
    id: CREDENTIAL,
    available: raison === undefined,
    ...(raison === undefined ? {} : { unavailableReason: raison }),
    checkedAt: new Date(),
  };
}

export const vaultwarden: Connector = {
  contract: CONTRAT_VAULTWARDEN,

  probe: () => Promise.resolve([sonder()]),

  list: (): Promise<CollectResult> => {
    const base = env.VAULTWARDEN_URL;
    const identifiant = env.VAULTWARDEN_CLIENT_ID;
    const secret = env.VAULTWARDEN_CLIENT_SECRET;
    const organisation = env.VAULTWARDEN_ORGANIZATION_ID;
    if (!base || !identifiant || !secret || !organisation) {
      return Promise.resolve({
        status: "failed",
        errors: [{ scope: "configuration", message: sonder().unavailableReason ?? "clé absente" }],
      });
    }
    return collecter(
      avecReprise(lecteurDistant(base, identifiant, secret, organisation)),
      base,
      organisation,
    );
  },

  // Aucun octroi dans ce lot, et le retrait reste à la main.
  plan: (intent) => {
    const base = env.VAULTWARDEN_URL;
    const organisation = env.VAULTWARDEN_ORGANIZATION_ID;
    return Promise.resolve(
      planifierRetraitManuel(intent, {
        systemKey: "vaultwarden",
        action: ACTION_RETRAIT,
        lieu: "de l'organisation Vaultwarden",
        liste: "la liste des membres de l'organisation",
        runbook: RUNBOOK,
        riskLevel: "high",
        ...(base && organisation ? { deeplink: adresseDesMembres(base, organisation) } : {}),
      }),
    );
  },
};
