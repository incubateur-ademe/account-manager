import { describe, expect, it } from "vitest";

import { lisLesComptes } from "@/connectors";

import {
  avecReprise,
  CONTRAT_MONSERVICESECURISE,
  collecter,
  ErreurDeLecture,
  type LecteurMss,
  lireRetryAfter,
} from "./monservicesecurise";

const TACCT = {
  id: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  nom: "TACCT",
  organisationResponsable: { nom: "ADEME", siret: "38529030900454" },
  nombreContributeurs: 4,
  besoinsSecurite: "moderes",
};
const FRICHES = {
  id: "9c1d2e3f-0000-4000-8000-000000000002",
  nom: "Cartofriches",
  organisationResponsable: { nom: null, siret: null },
  nombreContributeurs: 2,
};

/** Un lecteur qui rend, appel après appel, ce qu'on lui a confié, et compte ses appels. */
function lecteur(...reponses: readonly (unknown | Error)[]): LecteurMss & { appels: number } {
  let rang = 0;
  const lire = Object.assign(
    () => {
      lire.appels += 1;
      const reponse = reponses[Math.min(rang, reponses.length - 1)];
      rang += 1;
      return reponse instanceof Error ? Promise.reject(reponse) : Promise.resolve(reponse);
    },
    { appels: 0 },
  );
  return lire;
}

describe("la collecte de MonServiceSécurisé", () => {
  it("relève chaque service comme une ressource, sans compte ni accès, et le contrat le déclare", async () => {
    // Given la liste des services que voit la clé du référent
    const lire = lecteur({ donnees: [TACCT, FRICHES] });

    // When on collecte
    const resultat = await collecter(lire);

    // Then chaque service devient une ressource nommée, et rien d'autre : l'API ne dit pas
    // qui contribue, si bien qu'aucune identité ni aucun accès n'est inventé
    expect(resultat).toEqual({
      status: "ok",
      itemsSeen: 2,
      identities: [],
      resources: [
        { externalId: TACCT.id, label: "TACCT" },
        { externalId: FRICHES.id, label: "Cartofriches" },
      ],
      grants: [],
    });

    // Then le contrat dit ce vide, et le registre en tire que ce système ne lit pas les
    // comptes : aucun écran ne doit le ranger parmi les systèmes lus
    expect(CONTRAT_MONSERVICESECURISE.accesNonLus).toBeDefined();
    expect(lisLesComptes("monservicesecurise")).toBe(false);
    expect(lisLesComptes("scalingo")).toBe(true);
    expect(lisLesComptes("espace-membre")).toBe(true);

    // Then il ne promet ni octroi ni retrait, son API étant en lecture seule
    expect(Object.keys(CONTRAT_MONSERVICESECURISE.capabilities)).toEqual(["list"]);
    expect(CONTRAT_MONSERVICESECURISE.credentials.map(({ nominative }) => nominative)).toEqual([
      true,
    ]);
  });

  it("ne conclut jamais complet sur une lecture refusée, illisible, vide ou abîmée", async () => {
    // Given une clé révoquée : la collecte échoue, et dit pourquoi
    const refusee = await collecter(lecteur(new ErreurDeLecture("401 CLE_API_INVALIDE", 401)));
    expect(refusee).toEqual({
      status: "failed",
      errors: [{ scope: "services", message: "401 CLE_API_INVALIDE" }],
    });

    // Given une réponse qui n'a plus la forme attendue : rien n'est écrit
    const illisible = await collecter(lecteur({ services: [TACCT] }));
    expect(illisible.status).toBe("failed");

    // Given une liste vide : elle ne se distingue pas d'une clé qui a perdu ses droits, et
    // la collecte se dit partielle plutôt que de laisser croire qu'il n'y a plus de service
    const vide = await collecter(lecteur({ donnees: [] }));
    expect(vide.status).toBe("partial");
    expect(vide.status === "partial" ? vide.resources : null).toEqual([]);

    // Given un service sans nom et un service rendu deux fois : les autres restent lus, et
    // la collecte se dit partielle
    const abimee = await collecter(
      lecteur({ donnees: [TACCT, { id: "x", nom: "" }, TACCT, FRICHES] }),
    );
    expect(abimee.status).toBe("partial");
    if (abimee.status !== "partial") {
      return;
    }
    expect(abimee.resources.map(({ label }) => label)).toEqual(["TACCT", "Cartofriches"]);
    expect(abimee.errors.map(({ scope, itemRef }) => [scope, itemRef])).toEqual([
      ["service", undefined],
      ["services", TACCT.id],
    ]);
  });

  it("reprend une seule fois une lecture passagère, après l'attente que l'API demande", async () => {
    const pauses: number[] = [];
    const pause = (ms: number) => {
      pauses.push(ms);
      return Promise.resolve();
    };

    // Given un quota dépassé qui demande cinq secondes, puis une réponse
    const quota = lecteur(new ErreurDeLecture("429 QUOTA_DEPASSE", 429, 5_000), {
      donnees: [TACCT],
    });
    const apresQuota = await collecter(avecReprise(quota, pause));

    // Then la lecture attend ce qui est demandé, reprend, et aboutit
    expect(apresQuota.status).toBe("ok");
    expect(quota.appels).toBe(2);
    expect(pauses).toEqual([5_000]);

    // Given un quota qui ne se rouvre que dans une heure : attendre retarderait toute la
    // collecte de la nuit, donc la lecture échoue sans reprendre
    const longQuota = lecteur(new ErreurDeLecture("429 QUOTA_DEPASSE", 429, 3_600_000));
    expect((await collecter(avecReprise(longQuota, pause))).status).toBe("failed");
    expect(longQuota.appels).toBe(1);

    // Given une panne du serveur qui dure : une reprise, une seule, puis l'échec
    const panne = lecteur(new ErreurDeLecture("500 ERREUR_INTERNE", 500));
    expect((await collecter(avecReprise(panne, pause))).status).toBe("failed");
    expect(panne.appels).toBe(2);

    // Given une clé refusée : elle se refuserait à l'identique, rien n'est repris
    const refus = lecteur(new ErreurDeLecture("401 CLE_API_INVALIDE", 401));
    await collecter(avecReprise(refus, pause));
    expect(refus.appels).toBe(1);

    // Then l'attente se lit en secondes comme en date HTTP, et rien n'est inventé sans en-tête
    const maintenant = Date.parse("2026-11-20T10:00:00Z");
    expect(lireRetryAfter("30", maintenant)).toBe(30_000);
    expect(lireRetryAfter("Fri, 20 Nov 2026 10:01:00 GMT", maintenant)).toBe(60_000);
    expect(lireRetryAfter(null, maintenant)).toBeUndefined();
    expect(lireRetryAfter("bientôt", maintenant)).toBeUndefined();
  });
});
