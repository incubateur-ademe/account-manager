import { describe, expect, it } from "vitest";

import { lisLesComptes } from "@/connectors";

import {
  CONTRAT_GRAFANA,
  collecter,
  grafana,
  type LecteurGrafana,
  type LectureGrafana,
} from "./grafana";
import { avecReprise, ErreurDeLecture } from "./lecture-distante";

const BASE = "https://grafana.exemple.gouv.fr";

const ADMIN = {
  orgId: 1,
  userId: 1,
  email: "incubateur@exemple.gouv.fr",
  login: "admin",
  role: "Admin",
  lastSeenAt: "2026-11-20T09:00:00+01:00",
  isDisabled: false,
};
const CAMILLE = {
  orgId: 1,
  userId: 7,
  email: "camille.rivet@beta.gouv.fr",
  login: "camille.rivet",
  role: "Editor",
  isDisabled: false,
};
const DOMINIQUE = {
  orgId: 1,
  userId: 9,
  email: "dominique.martin@beta.gouv.fr",
  login: "dominique.martin@beta.gouv.fr",
  role: "Viewer",
  isDisabled: true,
};
const SACHA = { orgId: 1, userId: 12, email: "", login: "sacha", role: "Viewer" };

const NGC = { id: 3, orgId: 1, name: "ngc", email: "", memberCount: 2 };
const OPS = { id: 4, orgId: 1, name: "ops", email: "", memberCount: 1 };
const VIDE = { id: 5, orgId: 1, name: "sans membre", email: "", memberCount: 0 };

const equipes = (teams: readonly unknown[], totalCount = teams.length) => ({
  totalCount,
  teams,
  page: 1,
  perPage: 100,
});
const membres = (...comptes: readonly { userId: number }[]) =>
  comptes.map(({ userId }) => ({ orgId: 1, userId }));

const cleDe = (lecture: LectureGrafana): string => {
  switch (lecture.quoi) {
    case "comptes":
      return "comptes";
    case "equipes":
      return `equipes:${lecture.page}`;
    case "membres":
      return `membres:${lecture.equipe}`;
  }
};

/** Un lecteur qui rend, lecture par lecture et appel après appel, ce qu'on lui a confié. */
function lecteur(reponses: Record<string, readonly unknown[]>): LecteurGrafana & {
  appels: string[];
} {
  const rangs = new Map<string, number>();
  const lire = Object.assign(
    (lecture: LectureGrafana) => {
      const cle = cleDe(lecture);
      lire.appels.push(cle);
      const suite = reponses[cle];
      if (!suite) {
        return Promise.reject(new Error(`lecture inattendue : ${cle}`));
      }
      const rang = rangs.get(cle) ?? 0;
      rangs.set(cle, rang + 1);
      const reponse = suite[Math.min(rang, suite.length - 1)];
      return reponse instanceof Error ? Promise.reject(reponse) : Promise.resolve(reponse);
    },
    { appels: [] as string[] },
  );
  return lire;
}

describe("la collecte de Grafana", () => {
  it("relève chaque compte de l'organisation sous son rôle, et chaque appartenance à une équipe", async () => {
    // Given un administrateur, une éditrice dans deux équipes, un lecteur désactivé dans
    // une équipe, un lecteur sans adresse ni équipe, et une équipe sans membre
    const lire = lecteur({
      comptes: [[ADMIN, CAMILLE, DOMINIQUE, SACHA]],
      "equipes:1": [equipes([NGC, OPS, VIDE])],
      "membres:3": [membres(CAMILLE, DOMINIQUE)],
      "membres:4": [membres(CAMILLE)],
      "membres:5": [[]],
    });

    // When on collecte
    const resultat = await collecter(lire, BASE);

    // Then chaque compte est relevé sous son login, avec son adresse quand il en porte une,
    // et seul le compte désactivé le dit
    expect(resultat.status).toBe("ok");
    if (resultat.status !== "ok") {
      return;
    }
    expect(resultat.itemsSeen).toBe(4);
    expect(resultat.identities).toEqual([
      { externalId: "1", idKind: "opaque", handle: "admin", emails: [ADMIN.email] },
      { externalId: "7", idKind: "opaque", handle: "camille.rivet", emails: [CAMILLE.email] },
      {
        externalId: "9",
        idKind: "opaque",
        handle: DOMINIQUE.login,
        emails: [DOMINIQUE.email],
        details: [{ label: "État du compte", value: "désactivé" }],
      },
      { externalId: "12", idKind: "opaque", handle: "sacha" },
    ]);

    // Then l'organisation et chaque équipe sont des ressources, équipe vide comprise
    expect(resultat.resources).toEqual([
      {
        externalId: "org:1",
        label: "Organisation Grafana",
        url: "https://grafana.exemple.gouv.fr/org/users",
      },
      { externalId: "team:3", label: "Équipe ngc" },
      { externalId: "team:4", label: "Équipe ops" },
      { externalId: "team:5", label: "Équipe sans membre" },
    ]);

    // Then le rôle d'administration porte le nom que le socle compte, les autres celui que
    // Grafana rend, et chaque appartenance est un accès à l'équipe
    expect(resultat.grants).toEqual([
      { identityExternalId: "1", resourceExternalId: "org:1", role: "admin" },
      { identityExternalId: "7", resourceExternalId: "org:1", role: "Editor" },
      { identityExternalId: "9", resourceExternalId: "org:1", role: "Viewer" },
      { identityExternalId: "12", resourceExternalId: "org:1", role: "Viewer" },
      { identityExternalId: "7", resourceExternalId: "team:3", role: "member" },
      { identityExternalId: "9", resourceExternalId: "team:3", role: "member" },
      { identityExternalId: "7", resourceExternalId: "team:4", role: "member" },
    ]);

    // Then le contrat promet la lecture, sur un jeton qui n'est celui de personne, et le
    // retrait à la main, et il nomme ses rôles
    expect(Object.keys(CONTRAT_GRAFANA.capabilities)).toEqual(["list", "revoke"]);
    expect(CONTRAT_GRAFANA.capabilities.revoke?.map(({ tier }) => tier)).toEqual(["manual"]);
    expect(CONTRAT_GRAFANA.credentials.map(({ nominative }) => nominative)).toEqual([false]);
    expect(CONTRAT_GRAFANA.libelleDuRole?.("admin")).toBe("Administrateur");
    expect(CONTRAT_GRAFANA.libelleDuRole?.("Editor")).toBe("Éditeur");
    expect(CONTRAT_GRAFANA.libelleDuRole?.("member")).toBe("Membre");
    expect(lisLesComptes("grafana")).toBe(true);
  });

  it("ne passe jamais pour complète une liste d'équipes qui ne retrouve pas son total annoncé", async () => {
    // Given deux équipes annoncées, rendues une par page
    const paginee = lecteur({
      comptes: [[ADMIN, CAMILLE]],
      "equipes:1": [equipes([NGC], 2)],
      "equipes:2": [equipes([OPS], 2)],
      "membres:3": [membres(CAMILLE)],
      "membres:4": [[]],
    });

    // Then la lecture enchaîne les pages jusqu'au total, et se dit complète
    const complete = await collecter(paginee, BASE);
    expect(complete.status).toBe("ok");
    expect(paginee.appels).toEqual(["comptes", "equipes:1", "equipes:2", "membres:3", "membres:4"]);

    // Given trois équipes annoncées, dont la seconde page revient vide après une seule
    const tronquee = await collecter(
      lecteur({
        comptes: [[ADMIN]],
        "equipes:1": [equipes([NGC], 3)],
        "equipes:2": [equipes([], 3)],
        "membres:3": [[]],
      }),
      BASE,
    );

    // Then la collecte se dit partielle, garde ce qu'elle a lu, et dit ce qui manque
    expect(tronquee.status).toBe("partial");
    if (tronquee.status !== "partial") {
      return;
    }
    expect(tronquee.resources.map(({ externalId }) => externalId)).toEqual(["org:1", "team:3"]);
    expect(tronquee.errors).toEqual([
      { scope: "équipes", message: "1 lues pour 3 annoncées, la lecture n'est pas complète" },
    ]);
  });

  it("ne lit jamais un refus comme une organisation vide", async () => {
    // Given des comptes refusés : la collecte échoue, et dit pourquoi
    const refusee = await collecter(
      lecteur({ comptes: [new ErreurDeLecture("403 Permission denied", 403)] }),
      BASE,
    );
    expect(refusee).toEqual({
      status: "failed",
      errors: [{ scope: "comptes", message: "403 Permission denied" }],
    });

    // Given une réponse qui n'est pas une liste : rien n'est écrit
    const illisible = await collecter(lecteur({ comptes: [{ message: "ok" }] }), BASE);
    expect(illisible.status).toBe("failed");

    // Given des comptes lus et des équipes refusées : les accès à l'organisation restent
    // relevés, et le passage se dit partiel pour que les appartenances gardent leur état
    const sansEquipes = await collecter(
      lecteur({
        comptes: [[ADMIN, CAMILLE]],
        "equipes:1": [new ErreurDeLecture("403 Permission denied", 403)],
      }),
      BASE,
    );
    expect(sansEquipes.status).toBe("partial");
    if (sansEquipes.status !== "partial") {
      return;
    }
    expect(sansEquipes.resources.map(({ externalId }) => externalId)).toEqual(["org:1"]);
    expect(sansEquipes.grants.map(({ role }) => role)).toEqual(["admin", "Editor"]);
    expect(sansEquipes.errors).toEqual([{ scope: "équipes", message: "403 Permission denied" }]);

    // Given une équipe dont les membres ne se lisent pas : elle reste une ressource, les
    // autres équipes restent lues, et le passage se dit partiel
    const uneEquipeMuette = await collecter(
      lecteur({
        comptes: [[ADMIN, CAMILLE]],
        "equipes:1": [equipes([NGC, OPS])],
        "membres:3": [new ErreurDeLecture("500 Internal Server Error", 500)],
        "membres:4": [membres(CAMILLE)],
      }),
      BASE,
    );
    expect(uneEquipeMuette.status).toBe("partial");
    if (uneEquipeMuette.status !== "partial") {
      return;
    }
    expect(uneEquipeMuette.resources.map(({ externalId }) => externalId)).toEqual([
      "org:1",
      "team:3",
      "team:4",
    ]);
    expect(uneEquipeMuette.grants).toContainEqual({
      identityExternalId: "7",
      resourceExternalId: "team:4",
      role: "member",
    });
    expect(uneEquipeMuette.errors).toEqual([
      { scope: "équipes", itemRef: "team:3", message: "500 Internal Server Error" },
    ]);

    // Given une liste de comptes vide : une organisation garde toujours un administrateur
    const vide = await collecter(lecteur({ comptes: [[]], "equipes:1": [equipes([])] }), BASE);
    expect(vide.status).toBe("partial");

    // Then sans adresse ni jeton, la sonde dit ce qui manque, et la lecture n'est pas tentée
    const [sonde] = await grafana.probe();
    expect(sonde?.available).toBe(false);
    expect(sonde?.unavailableReason).toBe(
      "GRAFANA_URL et GRAFANA_TOKEN absentes de l'environnement",
    );
    expect((await grafana.list?.(undefined as never))?.status).toBe("failed");
  });

  it("signale une incohérence sans perdre ce qui reste lisible", async () => {
    // Given un compte rendu deux fois, un compte sans login, une équipe sans nom, et une
    // équipe qui cite un compte que la liste ne rend pas
    const abimee = await collecter(
      lecteur({
        comptes: [[ADMIN, CAMILLE, CAMILLE, { ...SACHA, login: "" }]],
        "equipes:1": [equipes([NGC, { ...OPS, name: "" }])],
        "membres:3": [membres(CAMILLE, { userId: 99 })],
      }),
      BASE,
    );

    // Then les autres restent lus, et chaque écart est une erreur unitaire
    expect(abimee.status).toBe("partial");
    if (abimee.status !== "partial") {
      return;
    }
    expect(abimee.identities.map(({ externalId }) => externalId)).toEqual(["1", "7"]);
    expect(abimee.grants).toContainEqual({
      identityExternalId: "7",
      resourceExternalId: "team:3",
      role: "member",
    });
    expect(abimee.errors.map(({ scope, itemRef }) => [scope, itemRef])).toEqual([
      ["comptes", undefined],
      ["équipes", undefined],
      ["comptes", "7"],
      ["équipes", "team:3"],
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
      comptes: [new ErreurDeLecture("503 Service Unavailable", 503), [ADMIN]],
      "equipes:1": [equipes([])],
    });

    // When on collecte avec reprise
    const apresPanne = await collecter(avecReprise(panne, pause), BASE);

    // Then la lecture attend, reprend la même demande, et aboutit
    expect(apresPanne.status).toBe("ok");
    expect(panne.appels).toEqual(["comptes", "comptes", "equipes:1"]);
    expect(pauses).toEqual([2_000]);

    // Given un délai dépassé qui dure : une reprise, une seule, puis l'échec
    const delai = Object.assign(new Error("délai dépassé"), { name: "TimeoutError" });
    const lent = lecteur({ comptes: [delai] });
    expect((await collecter(avecReprise(lent, pause), BASE)).status).toBe("failed");
    expect(lent.appels).toEqual(["comptes", "comptes"]);

    // Given un jeton refusé : il se refuserait à l'identique, rien n'est repris
    const refus = lecteur({ comptes: [new ErreurDeLecture("401 Unauthorized", 401)] });
    expect((await collecter(avecReprise(refus, pause), BASE)).status).toBe("failed");
    expect(refus.appels).toEqual(["comptes"]);
  });

  it("demande à chaque départ un retrait à la main, et rien à une arrivée", async () => {
    // Given le départ d'une personne dont deux comptes sont relevés dans Grafana
    const depart = {
      kind: "revoke",
      subject: {
        kind: "person",
        username: "camille.rivet",
        acces: [
          { identityExternalId: "7", identityHandle: "camille.rivet", role: "Editor" },
          { identityExternalId: "7", identityHandle: "camille.rivet", role: "member" },
          { identityExternalId: "31", identityHandle: "c.rivet@exemple.org", role: "Viewer" },
        ],
      },
    } as const;

    // When le connecteur planifie
    const [etape, ...autres] = await grafana.plan(depart, undefined as never);

    // Then une seule étape, manuelle, nomme chaque compte une fois
    expect(autres).toEqual([]);
    expect(etape).toMatchObject({
      systemKey: "grafana",
      capability: "revoke",
      tier: "manual",
      label:
        "Retirer camille.rivet (comptes camille.rivet, c.rivet@exemple.org) de l'organisation Grafana",
      riskLevel: "medium",
      idempotencyKey: "grafana:revoke:camille.rivet",
      manual: {
        doneWhen:
          "camille.rivet, c.rivet@exemple.org n'apparaissent plus dans la liste des utilisateurs de l'organisation.",
      },
    });

    // Then une arrivée ne reçoit aucune étape : ce connecteur ne sait rien donner
    expect(await grafana.plan({ ...depart, kind: "grant" }, undefined as never)).toEqual([]);
  });
});
