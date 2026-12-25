import { describe, expect, it } from "vitest";

import { lisLesComptes } from "@/connectors";

import {
  avecReprise,
  CONTRAT_SCALEWAY,
  collecter,
  ErreurDeLecture,
  type LecteurScaleway,
  type ListeScaleway,
  scaleway,
} from "./scaleway";

const ORGANISATION = "7d1f0e52-3c2b-4f1a-9a6e-0b5c4d3e2f10";

const PROPRIETAIRE = {
  id: "u-proprietaire",
  email: "incubateur@exemple.gouv.fr",
  username: "incubateur",
  type: "owner",
  mfa: true,
  locked: false,
};
const CAMILLE = {
  id: "u-camille",
  email: "camille.rivet@beta.gouv.fr",
  username: "camille",
  type: "member",
  mfa: true,
  locked: false,
};
const DOMINIQUE = {
  id: "u-dominique",
  email: "dominique.martin@beta.gouv.fr",
  username: "dominique",
  type: "member",
  mfa: false,
  locked: true,
};
const SACHA = {
  id: "u-sacha",
  email: "sacha@exemple.org",
  username: "sacha",
  type: "member",
  mfa: true,
  locked: false,
};

const NGC_ADMIN = {
  id: "g-ngc-admin",
  name: "ngc-admin",
  user_ids: [CAMILLE.id, DOMINIQUE.id],
  application_ids: [],
  managed: false,
};
const IAM_MANAGERS = {
  id: "g-iam",
  name: "IAM Managers",
  user_ids: [DOMINIQUE.id],
  application_ids: [],
  managed: false,
};
const NGC_APP = {
  id: "g-ngc-app",
  name: "ngc-app",
  user_ids: [],
  application_ids: ["a-cms"],
  managed: false,
};
const TOUS = { id: "g-tous", name: "All Users", user_ids: [], application_ids: [], managed: true };

const comptes = (users: readonly unknown[], total = users.length) => ({
  users,
  total_count: total,
});
const groupes = (liste: readonly unknown[], total = liste.length) => ({
  groups: liste,
  total_count: total,
});

type Reponse = unknown;

/** Un lecteur qui rend, liste par liste et appel après appel, ce qu'on lui a confié. */
function lecteur(reponses: Record<ListeScaleway, readonly Reponse[]>): LecteurScaleway & {
  appels: string[];
} {
  const rangs: Record<ListeScaleway, number> = { users: 0, groups: 0 };
  const lire = Object.assign(
    (liste: ListeScaleway, page: number) => {
      lire.appels.push(`${liste}:${page}`);
      const suite = reponses[liste];
      const reponse = suite[Math.min(rangs[liste], suite.length - 1)];
      rangs[liste] += 1;
      return reponse instanceof Error ? Promise.reject(reponse) : Promise.resolve(reponse);
    },
    { appels: [] as string[] },
  );
  return lire;
}

describe("la collecte de Scaleway", () => {
  it("relève chaque compte de l'organisation et chacune de ses appartenances à un groupe", async () => {
    // Given un propriétaire, un membre dans un groupe de startup, un membre verrouillé dans
    // deux groupes, un membre sans groupe, un groupe géré par Scaleway et un groupe qui ne
    // contient que des applications
    const lire = lecteur({
      users: [comptes([PROPRIETAIRE, CAMILLE, DOMINIQUE, SACHA])],
      groups: [groupes([NGC_ADMIN, TOUS, IAM_MANAGERS, NGC_APP])],
    });

    // When on collecte
    const resultat = await collecter(lire, ORGANISATION);

    // Then chaque compte est relevé avec son adresse, et seul le compte verrouillé le dit
    expect(resultat.status).toBe("ok");
    if (resultat.status !== "ok") {
      return;
    }
    expect(resultat.itemsSeen).toBe(4);
    expect(resultat.identities).toEqual([
      {
        externalId: PROPRIETAIRE.id,
        idKind: "opaque",
        handle: PROPRIETAIRE.email,
        emails: [PROPRIETAIRE.email],
      },
      { externalId: CAMILLE.id, idKind: "opaque", handle: CAMILLE.email, emails: [CAMILLE.email] },
      {
        externalId: DOMINIQUE.id,
        idKind: "opaque",
        handle: DOMINIQUE.email,
        emails: [DOMINIQUE.email],
        details: [{ label: "État du compte", value: "verrouillé" }],
      },
      { externalId: SACHA.id, idKind: "opaque", handle: SACHA.email, emails: [SACHA.email] },
    ]);

    // Then l'organisation et les groupes que Scaleway ne gère pas sont des ressources, y
    // compris celui qui ne contient que des applications
    expect(resultat.resources).toEqual([
      {
        externalId: ORGANISATION,
        label: "Organisation Scaleway",
        url: "https://console.scaleway.com/iam/users",
      },
      { externalId: NGC_ADMIN.id, label: "Groupe ngc-admin" },
      { externalId: IAM_MANAGERS.id, label: "Groupe IAM Managers" },
      { externalId: NGC_APP.id, label: "Groupe ngc-app" },
    ]);

    // Then chaque compte a accès à l'organisation sous son type, et chaque appartenance est
    // un accès au groupe. Le membre sans groupe garde son accès à l'organisation.
    expect(resultat.grants).toEqual([
      { identityExternalId: PROPRIETAIRE.id, resourceExternalId: ORGANISATION, role: "owner" },
      { identityExternalId: CAMILLE.id, resourceExternalId: ORGANISATION, role: "member" },
      { identityExternalId: DOMINIQUE.id, resourceExternalId: ORGANISATION, role: "member" },
      { identityExternalId: SACHA.id, resourceExternalId: ORGANISATION, role: "member" },
      { identityExternalId: CAMILLE.id, resourceExternalId: NGC_ADMIN.id, role: "member" },
      { identityExternalId: DOMINIQUE.id, resourceExternalId: NGC_ADMIN.id, role: "member" },
      { identityExternalId: DOMINIQUE.id, resourceExternalId: IAM_MANAGERS.id, role: "member" },
    ]);

    // Then le contrat lit sur une clé nominative, retire à la main, et nomme ses rôles
    expect(Object.keys(CONTRAT_SCALEWAY.capabilities)).toEqual(["list", "revoke"]);
    expect(CONTRAT_SCALEWAY.credentials.map(({ nominative }) => nominative)).toEqual([true]);
    expect(CONTRAT_SCALEWAY.libelleDuRole?.("owner")).toBe("Propriétaire");
    expect(CONTRAT_SCALEWAY.libelleDuRole?.("member")).toBe("Membre");
    expect(lisLesComptes("scaleway")).toBe(true);
  });

  it("ne passe jamais pour complète une liste qui ne retrouve pas son total annoncé", async () => {
    // Given trois comptes annoncés, dont la seconde page revient vide après deux
    const tronquee = lecteur({
      users: [comptes([PROPRIETAIRE, CAMILLE], 3), comptes([], 3)],
      groups: [groupes([NGC_ADMIN])],
    });

    // When on collecte
    const resultat = await collecter(tronquee, ORGANISATION);

    // Then la collecte se dit partielle, garde ce qu'elle a lu, et dit ce qui manque
    expect(tronquee.appels).toEqual(["users:1", "users:2", "groups:1"]);
    expect(resultat.status).toBe("partial");
    if (resultat.status !== "partial") {
      return;
    }
    expect(resultat.identities.map(({ externalId }) => externalId)).toEqual([
      PROPRIETAIRE.id,
      CAMILLE.id,
    ]);
    // Le membre verrouillé de ngc-admin n'a pas été lu : son appartenance ne s'invente pas
    expect(resultat.errors).toEqual([
      { scope: "comptes", message: "2 lus pour 3 annoncés, la lecture n'est pas complète" },
      {
        scope: "groupes",
        itemRef: NGC_ADMIN.id,
        message: "le groupe ngc-admin cite un compte absent de la liste des comptes",
      },
    ]);

    // Given des groupes rendus au-delà de leur total annoncé
    const debordee = await collecter(
      lecteur({
        users: [comptes([PROPRIETAIRE])],
        groups: [groupes([NGC_APP, IAM_MANAGERS], 1)],
      }),
      ORGANISATION,
    );

    // Then l'écart se signale aussi, dans l'autre sens
    expect(debordee.status === "partial" && debordee.errors).toEqual([
      { scope: "groupes", message: "2 lus pour 1 annoncés, la lecture n'est pas complète" },
      {
        scope: "groupes",
        itemRef: IAM_MANAGERS.id,
        message: "le groupe IAM Managers cite un compte absent de la liste des comptes",
      },
    ]);
  });

  it("ne lit jamais un refus comme une organisation vide", async () => {
    // Given des comptes refusés : la collecte échoue, et dit pourquoi
    const refusee = await collecter(
      lecteur({
        users: [new ErreurDeLecture("403 insufficient permissions", 403)],
        groups: [groupes([])],
      }),
      ORGANISATION,
    );
    expect(refusee).toEqual({
      status: "failed",
      errors: [{ scope: "comptes", message: "403 insufficient permissions" }],
    });

    // Given des comptes lus et des groupes refusés : les accès à l'organisation restent
    // relevés, et le passage se dit partiel pour que les appartenances gardent leur état
    const sansGroupes = await collecter(
      lecteur({
        users: [comptes([PROPRIETAIRE, CAMILLE])],
        groups: [new ErreurDeLecture("403 insufficient permissions", 403)],
      }),
      ORGANISATION,
    );
    expect(sansGroupes.status).toBe("partial");
    if (sansGroupes.status !== "partial") {
      return;
    }
    expect(sansGroupes.resources.map(({ externalId }) => externalId)).toEqual([ORGANISATION]);
    expect(sansGroupes.grants.map(({ role }) => role)).toEqual(["owner", "member"]);
    expect(sansGroupes.errors).toEqual([
      { scope: "groupes", message: "403 insufficient permissions" },
    ]);

    // Given une liste de comptes vide : une organisation a toujours son propriétaire
    const vide = await collecter(
      lecteur({ users: [comptes([])], groups: [groupes([])] }),
      ORGANISATION,
    );
    expect(vide.status).toBe("partial");

    // Given une réponse sans total annoncé : rien n'est écrit
    const illisible = await collecter(
      lecteur({ users: [{ users: [PROPRIETAIRE] }], groups: [groupes([])] }),
      ORGANISATION,
    );
    expect(illisible.status).toBe("failed");

    // Then sans clé, la sonde dit ce qui manque, et la lecture n'est pas tentée
    const [sonde] = await scaleway.probe();
    expect(sonde?.available).toBe(false);
    expect(sonde?.unavailableReason).toBe(
      "SCALEWAY_API_SECRET_KEY et SCALEWAY_ORGANIZATION_ID absentes de l'environnement",
    );
    expect((await scaleway.list?.(undefined as never))?.status).toBe("failed");
  });

  it("signale une incohérence sans perdre ce qui reste lisible", async () => {
    // Given un compte rendu deux fois, un compte sans adresse, et un groupe qui cite un
    // compte que la liste ne rend pas
    const abimee = await collecter(
      lecteur({
        users: [comptes([PROPRIETAIRE, CAMILLE, CAMILLE, { ...SACHA, email: "" }])],
        groups: [groupes([{ ...NGC_ADMIN, user_ids: [CAMILLE.id, "u-inconnu"] }])],
      }),
      ORGANISATION,
    );

    // Then les autres restent lus, et chaque écart est une erreur unitaire
    expect(abimee.status).toBe("partial");
    if (abimee.status !== "partial") {
      return;
    }
    expect(abimee.identities.map(({ externalId }) => externalId)).toEqual([
      PROPRIETAIRE.id,
      CAMILLE.id,
    ]);
    expect(abimee.grants).toContainEqual({
      identityExternalId: CAMILLE.id,
      resourceExternalId: NGC_ADMIN.id,
      role: "member",
    });
    expect(abimee.errors.map(({ scope, itemRef }) => [scope, itemRef])).toEqual([
      ["comptes", undefined],
      ["comptes", CAMILLE.id],
      ["groupes", NGC_ADMIN.id],
    ]);

    // Given des comptes dont aucun ne porte plus `locked` : chacun reste lu, mais tous les
    // verrous disparaîtraient en silence
    const sansVerrou = await collecter(
      lecteur({
        users: [comptes([PROPRIETAIRE, DOMINIQUE].map(({ locked: _, ...compte }) => compte))],
        groups: [groupes([])],
      }),
      ORGANISATION,
    );

    // Then la collecte se dit partielle, et dit pourquoi
    expect(sansVerrou.status).toBe("partial");
    expect(sansVerrou.status === "partial" && sansVerrou.identities).toHaveLength(2);
    expect(sansVerrou.status === "partial" && sansVerrou.errors).toEqual([
      {
        scope: "comptes",
        message:
          "aucun des 2 comptes lus ne porte locked, la forme de la réponse a changé et les comptes verrouillés passeraient pour actifs",
      },
    ]);
  });

  it("reprend une seule fois une lecture passagère, et jamais un refus", async () => {
    const pauses: number[] = [];
    const pause = (ms: number) => {
      pauses.push(ms);
      return Promise.resolve();
    };

    // Given une panne du serveur, puis une réponse
    const panne = lecteur({
      users: [new ErreurDeLecture("503 service unavailable", 503), comptes([PROPRIETAIRE])],
      groups: [groupes([])],
    });

    // When on collecte avec reprise
    const apresPanne = await collecter(avecReprise(panne, pause), ORGANISATION);

    // Then la lecture attend, reprend la même page, et aboutit
    expect(apresPanne.status).toBe("ok");
    expect(panne.appels).toEqual(["users:1", "users:1", "groups:1"]);
    expect(pauses).toEqual([2_000]);

    // Given un délai dépassé qui dure : une reprise, une seule, puis l'échec
    const delai = Object.assign(new Error("délai dépassé"), { name: "TimeoutError" });
    const lent = lecteur({ users: [delai], groups: [groupes([])] });
    expect((await collecter(avecReprise(lent, pause), ORGANISATION)).status).toBe("failed");
    expect(lent.appels).toEqual(["users:1", "users:1"]);

    // Given une clé refusée : elle se refuserait à l'identique, rien n'est repris
    const refus = lecteur({
      users: [new ErreurDeLecture("401 authentication is denied", 401)],
      groups: [groupes([])],
    });
    expect((await collecter(avecReprise(refus, pause), ORGANISATION)).status).toBe("failed");
    expect(refus.appels).toEqual(["users:1"]);
  });

  it("demande le retrait à la main au départ d'une personne", async () => {
    // Given le départ d'une personne relevée dans l'organisation et dans un groupe
    const acces = {
      systemKey: "scaleway",
      identityExternalId: CAMILLE.id,
      identityHandle: CAMILLE.email,
    };
    const depart = {
      kind: "revoke",
      subject: {
        kind: "person",
        username: "camille.rivet",
        acces: [
          { ...acces, resourceExternalId: ORGANISATION, role: "member" },
          { ...acces, resourceExternalId: NGC_ADMIN.id, role: "member" },
        ],
      },
    } as const;

    // When le connecteur planifie, sans aucune clé dans l'environnement
    const [etape, ...autres] = await scaleway.plan(depart, undefined as never);

    // Then une seule étape, manuelle, nomme le compte une fois et mène à la console
    expect(autres).toEqual([]);
    expect(etape).toMatchObject({
      systemKey: "scaleway",
      capability: "revoke",
      tier: "manual",
      label: "Retirer camille.rivet (compte camille.rivet@beta.gouv.fr) de l'organisation Scaleway",
      riskLevel: "high",
      idempotencyKey: "scaleway:revoke:camille.rivet",
      manual: {
        runbook: CONTRAT_SCALEWAY.runbook,
        deeplink: "https://console.scaleway.com/iam/users",
        doneWhen:
          "camille.rivet@beta.gouv.fr n'apparaît plus dans la liste des comptes de l'organisation.",
      },
    });

    // Then la marche à suivre prévient du propriétaire et de la clé de collecte
    expect(etape?.manual?.runbook).toContain("propriétaire de l'organisation");
    expect(etape?.manual?.runbook).toContain("Si la collecte utilise sa clé");

    // Then une arrivée ne reçoit aucune étape : ce connecteur ne sait rien donner
    expect(await scaleway.plan({ ...depart, kind: "grant" }, undefined as never)).toEqual([]);
  });
});
