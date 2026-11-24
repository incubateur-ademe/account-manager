import { describe, expect, it } from "vitest";

import { lisLesComptes } from "@/connectors";

import { ErreurDeLecture } from "./lecture-distante";
import { CONTRAT_TEAMS, collecter, teams } from "./teams";

const EQUIPE = "19:equipe-incubateur";

const identite = (id: string, displayName: string | null, ...emails: string[]) => ({
  id,
  displayName,
  upn: null,
  emails,
  lastActivity: null,
});

const PROPRIETAIRE = identite("u-proprietaire", "Bot Incubateur", "bot.incubateur@ademe.fr");
const CAMILLE = identite("u-camille", "Camille Rivet", "camille.rivet.ext@ademe.fr");
const SANS_ADRESSE = identite("u-sans-adresse", "Dominique Martin");
const INVITEE = identite("u-invitee", null, "sacha@exemple.org");

const acces = (identity: string, role: string, state = "present") => ({
  identity,
  resource: EQUIPE,
  role,
  state,
});

/** Le relevé que le bot rend, dans la forme de sa version 2. */
const releve = (reste: Record<string, unknown> = {}) => ({
  schemaVersion: 2,
  status: "ok",
  errors: [],
  identities: [PROPRIETAIRE, CAMILLE, SANS_ADRESSE, INVITEE],
  resources: [
    { id: EQUIPE, kind: "team", displayName: "C-INCUBATEUR" },
    {
      id: "19:canal-general",
      kind: "channel",
      displayName: "Général",
      teamId: EQUIPE,
      membershipType: "standard",
    },
  ],
  grants: [
    acces("u-proprietaire", "owner"),
    acces("u-camille", "member"),
    acces("u-sans-adresse", "guest"),
    acces("u-invitee", "guest", "pending"),
  ],
  totals: [{ teamId: EQUIPE, members: 3 }],
  ...reste,
});

const collecterSur = (reponse: unknown) =>
  collecter(() => (reponse instanceof Error ? Promise.reject(reponse) : Promise.resolve(reponse)));

describe("la collecte de Teams", () => {
  it("relève chaque membre de l'équipe sous son rôle, et chaque invité qui n'a pas accepté", async () => {
    // Given le relevé du bot : un propriétaire, une membre, un invité sans adresse lisible,
    // une invitée qui n'a pas encore accepté, l'équipe et un de ses canaux
    const resultat = await collecterSur(releve());

    // Then chaque compte est relevé sous son adresse, et sous son nom faute d'adresse
    expect(resultat.status).toBe("ok");
    if (resultat.status !== "ok") {
      return;
    }
    expect(resultat.itemsSeen).toBe(4);
    expect(resultat.identities).toEqual([
      {
        externalId: "u-proprietaire",
        idKind: "opaque",
        handle: "bot.incubateur@ademe.fr",
        emails: ["bot.incubateur@ademe.fr"],
      },
      {
        externalId: "u-camille",
        idKind: "opaque",
        handle: "camille.rivet.ext@ademe.fr",
        emails: ["camille.rivet.ext@ademe.fr"],
      },
      { externalId: "u-sans-adresse", idKind: "opaque", handle: "Dominique Martin" },
      {
        externalId: "u-invitee",
        idKind: "opaque",
        handle: "sacha@exemple.org",
        emails: ["sacha@exemple.org"],
      },
    ]);

    // Then seule l'équipe est une ressource : un canal standard ne porte aucun accès à lui
    expect(resultat.resources).toEqual([{ externalId: EQUIPE, label: "Équipe C-INCUBATEUR" }]);

    // Then chaque accès porte le rôle que le bot rend, et l'invitation le préfixe des accès
    // en attente
    expect(resultat.grants).toEqual([
      { identityExternalId: "u-proprietaire", resourceExternalId: EQUIPE, role: "owner" },
      { identityExternalId: "u-camille", resourceExternalId: EQUIPE, role: "member" },
      { identityExternalId: "u-sans-adresse", resourceExternalId: EQUIPE, role: "guest" },
      { identityExternalId: "u-invitee", resourceExternalId: EQUIPE, role: "invite:guest" },
    ]);

    // Then le contrat promet la lecture, sur un jeton qui n'est celui de personne, et le
    // retrait à la main, et il nomme ses rôles
    expect(Object.keys(CONTRAT_TEAMS.capabilities)).toEqual(["list", "revoke"]);
    expect(CONTRAT_TEAMS.capabilities.revoke?.map(({ tier }) => tier)).toEqual(["manual"]);
    expect(CONTRAT_TEAMS.credentials.map(({ nominative }) => nominative)).toEqual([false]);
    expect(CONTRAT_TEAMS.libelleDuRole?.("guest")).toBe("Invité");
    expect(CONTRAT_TEAMS.libelleDuRole?.("invite:guest")).toBe("Invité, invitation en attente");
    expect(lisLesComptes("teams-o365")).toBe(true);
  });

  it("ne conclut jamais sur un relevé qu'il ne sait pas lire", async () => {
    // Given un bot qui a changé la forme de son relevé : rien n'est lu, et la raison est dite
    expect(await collecterSur(releve({ schemaVersion: 3 }))).toEqual({
      status: "failed",
      errors: [
        {
          scope: "relevé",
          message: "le bot rend la version 3 de son relevé, ce connecteur lit la version 2",
        },
      ],
    });

    // Given un jeton que le bot ne connaît plus : la collecte échoue avec sa raison
    expect(await collecterSur(new ErreurDeLecture("401 Jeton inconnu ou révoqué.", 401))).toEqual({
      status: "failed",
      errors: [{ scope: "relevé", message: "401 Jeton inconnu ou révoqué." }],
    });

    // Given une réponse sans version, puis une version juste sur une forme fausse
    expect((await collecterSur({ status: "ok" })).status).toBe("failed");
    expect((await collecterSur({ schemaVersion: 2, status: "ok" })).status).toBe("failed");

    // Given un bot qui n'a pas pu lire les membres : son échec reste un échec, avec sa raison
    expect(
      await collecterSur(
        releve({
          status: "failed",
          errors: [{ scope: "members", message: "Graph a refusé la lecture." }],
          identities: [],
          resources: [],
          grants: [],
          totals: [],
        }),
      ),
    ).toEqual({
      status: "failed",
      errors: [{ scope: "members", message: "Graph a refusé la lecture." }],
    });

    // Then sans adresse ni jeton, la sonde dit ce qui manque, et la lecture n'est pas tentée
    const [sonde] = await teams.probe();
    expect(sonde?.available).toBe(false);
    expect(sonde?.unavailableReason).toBe(
      "TEAMS_BOT_URL et TEAMS_BOT_TOKEN absentes de l'environnement",
    );
    expect((await teams.list?.(undefined as never))?.status).toBe("failed");
  });

  it("ne passe jamais pour complet un relevé que le bot ou son total démentent", async () => {
    // Given un relevé que le bot dit partiel : ses erreurs se transmettent, et ce qu'il a
    // lu reste relevé
    const partiel = await collecterSur(
      releve({
        status: "partial",
        errors: [{ scope: "registry", message: "Magasin illisible." }],
      }),
    );
    expect(partiel.status).toBe("partial");
    expect(partiel.status === "partial" && partiel.errors).toEqual([
      { scope: "registry", message: "Magasin illisible." },
    ]);
    expect(partiel.status === "partial" && partiel.grants).toHaveLength(4);

    // Given un bot qui annonce cinq membres et n'en rend que trois
    const tronque = await collecterSur(releve({ totals: [{ teamId: EQUIPE, members: 5 }] }));
    expect(tronque.status === "partial" && tronque.errors).toEqual([
      {
        scope: "membres",
        itemRef: EQUIPE,
        message: "3 lus pour 5 annoncés, la lecture n'est pas complète",
      },
    ]);

    // Given un relevé dit partiel sans raison, puis un relevé sans aucun membre
    expect((await collecterSur(releve({ status: "partial" }))).status).toBe("partial");
    const vide = await collecterSur(releve({ identities: [], grants: [], totals: [] }));
    expect(vide.status).toBe("partial");

    // Given un membre rendu deux fois, un membre sans identifiant, et un accès qui cite un
    // compte que le relevé ne rend pas
    const abime = await collecterSur(
      releve({
        identities: [PROPRIETAIRE, CAMILLE, CAMILLE, identite("", "Sans identifiant")],
        grants: [
          acces("u-proprietaire", "owner"),
          acces("u-camille", "member"),
          acces("u-inconnu", "member"),
        ],
        totals: [{ teamId: EQUIPE, members: 2 }],
      }),
    );

    // Then les autres restent lus, et chaque écart est une erreur unitaire
    expect(abime.status).toBe("partial");
    if (abime.status !== "partial") {
      return;
    }
    expect(abime.identities.map(({ externalId }) => externalId)).toEqual([
      "u-proprietaire",
      "u-camille",
    ]);
    expect(abime.grants.map(({ role }) => role)).toEqual(["owner", "member"]);
    expect(abime.errors.map(({ scope, itemRef }) => [scope, itemRef])).toEqual([
      ["membres", undefined],
      ["membres", "u-camille"],
      ["accès", "u-inconnu"],
    ]);
  });

  it("demande à chaque départ un retrait à la main, et rien à une arrivée", async () => {
    // Given le départ d'une personne sans compte relevé dans l'équipe
    const depart = {
      kind: "revoke",
      subject: { kind: "person", username: "camille.rivet" },
    } as const;

    // When le connecteur planifie
    const [etape, ...autres] = await teams.plan(depart, undefined as never);

    // Then une seule étape, manuelle, dit quoi chercher et rappelle que le compte reste
    // dans l'annuaire
    expect(autres).toEqual([]);
    expect(etape).toMatchObject({
      systemKey: "teams-o365",
      capability: "revoke",
      tier: "manual",
      label: "Retirer camille.rivet de l'équipe Teams",
      riskLevel: "medium",
      idempotencyKey: "teams-o365:revoke:camille.rivet",
    });
    expect(etape?.manual?.doneWhen).toContain("la liste des membres de l'équipe");
    expect(etape?.manual?.runbook).toContain("Son compte reste dans l'annuaire");

    // Then une arrivée ne reçoit aucune étape : ce connecteur ne sait rien donner
    expect(await teams.plan({ ...depart, kind: "grant" }, undefined as never)).toEqual([]);
  });
});
