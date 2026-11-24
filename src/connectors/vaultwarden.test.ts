import { describe, expect, it } from "vitest";

import { lisLesComptes } from "@/connectors";

import { ErreurDeLecture } from "./lecture-distante";
import { CONTRAT_VAULTWARDEN, collecter, vaultwarden } from "./vaultwarden";

const BASE = "https://coffre.exemple.gouv.fr";
const ORGANISATION = "7d1f0e52-3c2b-4f1a-9a6e-0b5c4d3e2f10";
const MEMBRES = `${BASE}/#/organizations/${ORGANISATION}/members`;

const membre = (
  userId: string,
  email: string,
  type: number,
  status: number,
  reste: Record<string, unknown> = {},
) => ({
  id: `m-${userId}`,
  userId,
  email,
  type,
  status,
  accessAll: false,
  twoFactorEnabled: true,
  collections: [],
  groups: [],
  object: "organizationUserUserDetails",
  ...reste,
});

const PROPRIETAIRE = membre("u-proprietaire", "coffre@exemple.gouv.fr", 0, 2);
const CAMILLE = membre("u-camille", "camille.rivet@beta.gouv.fr", 2, 2);
const DOMINIQUE = membre("u-dominique", "dominique.martin@beta.gouv.fr", 2, 2, {
  twoFactorEnabled: false,
});
const INVITEE = membre("u-invitee", "sacha@exemple.org", 2, 0, { twoFactorEnabled: false });
const REVOQUE = membre("u-revoque", "alex@beta.gouv.fr", 1, -1);
const GESTIONNAIRE = membre("u-gestionnaire", "lou@beta.gouv.fr", 4, 2);

const liste = (data: readonly unknown[], continuationToken: string | null = null) => ({
  data,
  object: "list",
  continuationToken,
});

const collecterSur = (reponse: unknown) =>
  collecter(
    () => (reponse instanceof Error ? Promise.reject(reponse) : Promise.resolve(reponse)),
    BASE,
    ORGANISATION,
  );

describe("la collecte de Vaultwarden", () => {
  it("relève chaque membre de l'organisation sous son type, et rien de ce qu'il y voit", async () => {
    // Given un propriétaire, une utilisatrice, un utilisateur sans double authentification,
    // une invitée, un administrateur révoqué et un gestionnaire
    const resultat = await collecterSur(
      liste([PROPRIETAIRE, CAMILLE, DOMINIQUE, INVITEE, REVOQUE, GESTIONNAIRE]),
    );

    // Then chaque membre est relevé avec son adresse, dit sa double authentification, et
    // seul le membre révoqué dit son état
    expect(resultat.status).toBe("ok");
    if (resultat.status !== "ok") {
      return;
    }
    expect(resultat.itemsSeen).toBe(6);
    expect(resultat.identities).toContainEqual({
      externalId: "u-camille",
      idKind: "opaque",
      handle: CAMILLE.email,
      emails: [CAMILLE.email],
      details: [{ label: "Double authentification", value: "activée" }],
    });
    expect(resultat.identities).toContainEqual({
      externalId: "u-revoque",
      idKind: "opaque",
      handle: REVOQUE.email,
      emails: [REVOQUE.email],
      details: [
        { label: "Double authentification", value: "activée" },
        { label: "État du compte", value: "révoqué" },
      ],
    });
    expect(
      resultat.identities.find(({ externalId }) => externalId === "u-dominique")?.details,
    ).toEqual([{ label: "Double authentification", value: "absente" }]);

    // Then l'organisation est la seule ressource : ni collection ni groupe ne sont relevés
    expect(resultat.resources).toEqual([
      { externalId: ORGANISATION, label: "Organisation Vaultwarden", url: MEMBRES },
    ]);

    // Then chaque membre porte un accès à l'organisation sous son type, les deux rôles
    // d'administration sous les noms que le socle compte, et une invitation le préfixe des
    // accès en attente
    expect(resultat.grants).toEqual([
      { identityExternalId: "u-proprietaire", resourceExternalId: ORGANISATION, role: "owner" },
      { identityExternalId: "u-camille", resourceExternalId: ORGANISATION, role: "user" },
      { identityExternalId: "u-dominique", resourceExternalId: ORGANISATION, role: "user" },
      { identityExternalId: "u-invitee", resourceExternalId: ORGANISATION, role: "invite:user" },
      { identityExternalId: "u-revoque", resourceExternalId: ORGANISATION, role: "admin" },
      { identityExternalId: "u-gestionnaire", resourceExternalId: ORGANISATION, role: "manager" },
    ]);

    // Then le contrat promet la lecture, qu'il dit fragile, et le retrait à la main
    expect(Object.keys(CONTRAT_VAULTWARDEN.capabilities)).toEqual(["list", "revoke"]);
    expect(CONTRAT_VAULTWARDEN.capabilities.list?.[0].fragile).toBe(true);
    expect(CONTRAT_VAULTWARDEN.capabilities.revoke?.map(({ tier }) => tier)).toEqual(["manual"]);
    expect(CONTRAT_VAULTWARDEN.credentials.map(({ nominative }) => nominative)).toEqual([false]);
    expect(CONTRAT_VAULTWARDEN.libelleDuRole?.("owner")).toBe("Propriétaire");
    expect(CONTRAT_VAULTWARDEN.libelleDuRole?.("invite:user")).toBe(
      "Utilisateur, invitation en attente",
    );
    expect(CONTRAT_VAULTWARDEN.libelleDuRole?.("constructor")).toBe("constructor");
    expect(lisLesComptes("vaultwarden")).toBe(true);
  });

  it("ne lit jamais un refus comme une organisation vide", async () => {
    // Given une clé refusée : la collecte échoue, et dit pourquoi
    expect(await collecterSur(new ErreurDeLecture("401 Invalid client_id", 401))).toEqual({
      status: "failed",
      errors: [{ scope: "membres", message: "401 Invalid client_id" }],
    });

    // Given une réponse qui n'est pas une liste : rien n'est écrit
    expect((await collecterSur({ message: "ok" })).status).toBe("failed");

    // Given une liste de membres vide : une organisation garde toujours un propriétaire
    expect((await collecterSur(liste([]))).status).toBe("partial");

    // Given une liste qui annonce une suite : elle ne passe pas pour complète
    const avecSuite = await collecterSur(liste([PROPRIETAIRE], "page-suivante"));
    expect(avecSuite.status === "partial" && avecSuite.errors).toEqual([
      { scope: "membres", message: "la réponse annonce une suite, la lecture n'est pas complète" },
    ]);

    // Given un membre rendu deux fois, un membre sans adresse, un type et un statut que le
    // connecteur ne connaît pas
    const abimee = await collecterSur(
      liste([
        PROPRIETAIRE,
        CAMILLE,
        CAMILLE,
        membre("u-sans-adresse", "", 2, 2),
        membre("u-type", "type@beta.gouv.fr", 7, 2),
        membre("u-statut", "statut@beta.gouv.fr", 2, 5),
      ]),
    );

    // Then les membres lisibles restent relevés, et chaque écart est une erreur unitaire. Un
    // type inconnu n'est rangé sous aucun rôle : il pourrait être une administration.
    expect(abimee.status).toBe("partial");
    if (abimee.status !== "partial") {
      return;
    }
    expect(abimee.identities.map(({ externalId }) => externalId)).toEqual([
      "u-proprietaire",
      "u-camille",
    ]);
    expect(abimee.errors.map(({ scope, itemRef }) => [scope, itemRef])).toEqual([
      ["membres", undefined],
      ["membres", "u-camille"],
      ["membres", "u-type"],
      ["membres", "u-statut"],
    ]);

    // Then sans adresse ni clé, la sonde dit ce qui manque, et la lecture n'est pas tentée
    const [sonde] = await vaultwarden.probe();
    expect(sonde?.available).toBe(false);
    expect(sonde?.unavailableReason).toBe(
      "VAULTWARDEN_URL, VAULTWARDEN_CLIENT_ID, VAULTWARDEN_CLIENT_SECRET et VAULTWARDEN_ORGANIZATION_ID absentes de l'environnement",
    );
    expect((await vaultwarden.list?.(undefined as never))?.status).toBe("failed");
  });

  it("demande à chaque départ un retrait à la main, que le compte soit relevé ou non", async () => {
    // Given une personne dont la collecte a relevé un compte dans le coffre
    const [connue, ...autres] = await vaultwarden.plan(
      {
        kind: "revoke",
        subject: {
          kind: "person",
          username: "camille.rivet",
          acces: [
            {
              identityExternalId: "u-camille",
              identityHandle: CAMILLE.email,
              resourceExternalId: ORGANISATION,
              role: "user",
            },
          ],
        },
      },
      undefined as never,
    );

    // Then une seule étape, manuelle, nomme le compte à retirer. Elle ne porte aucun lien :
    // sans adresse du coffre en environnement, il n'y a rien à ouvrir.
    expect(autres).toEqual([]);
    expect(connue).toMatchObject({
      systemKey: "vaultwarden",
      capability: "revoke",
      tier: "manual",
      label:
        "Retirer camille.rivet (compte camille.rivet@beta.gouv.fr) de l'organisation Vaultwarden",
      params: { username: "camille.rivet" },
      riskLevel: "high",
      idempotencyKey: "vaultwarden:revoke:camille.rivet",
      manual: {
        doneWhen:
          "camille.rivet@beta.gouv.fr n'apparaît plus dans la liste des membres de l'organisation.",
      },
    });
    expect(connue?.manual?.deeplink).toBeUndefined();
    // Le retrait ne change aucun secret que la personne a vu : la marche à suivre le dit.
    expect(connue?.manual?.runbook).toContain("Renouveler ensuite les secrets");

    // Given une personne sans compte relevé
    const depart = {
      kind: "revoke",
      subject: { kind: "person", username: "sacha.durand" },
    } as const;
    const [inconnue] = await vaultwarden.plan(depart, undefined as never);

    // Then l'étape sort quand même, et dit quoi chercher
    expect(inconnue?.label).toBe("Retirer sacha.durand de l'organisation Vaultwarden");
    expect(inconnue?.manual?.doneWhen).toContain("Aucun compte au nom de sacha.durand");

    // Then le connecteur ne répond qu'à un départ de personne
    expect(await vaultwarden.plan({ ...depart, kind: "grant" }, undefined as never)).toEqual([]);
    expect(
      await vaultwarden.plan(
        { kind: "revoke", subject: { kind: "service", key: "vaultwarden-bot" } },
        undefined as never,
      ),
    ).toEqual([]);
  });
});
