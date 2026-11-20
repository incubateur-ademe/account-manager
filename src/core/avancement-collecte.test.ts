import { describe, expect, it } from "vitest";

import {
  type Avancement,
  avancementDeCollecte,
  dureesDesReleves,
  type EtapePrevue,
  type ReleveLu,
} from "./avancement-collecte";

const ETAPES: EtapePrevue[] = [
  { cle: "espace-membre", nom: "Référentiel des personnes", titre: "Lecture du référentiel" },
  { cle: "github", nom: "GitHub", titre: "Lecture de GitHub" },
  { cle: "notion", nom: "Notion", titre: "Lecture de Notion" },
  { cle: "scalingo", nom: "Scalingo", titre: "Lecture de Scalingo" },
];

const CLIC = new Date("2026-11-20T15:32:00.000Z");
const DEBUT = new Date("2026-11-20T15:32:00.400Z");
const FIN = new Date("2026-11-20T15:35:10.000Z");

function aSecondes(secondes: number): Date {
  return new Date(DEBUT.getTime() + secondes * 1000);
}

function suivre(entree: {
  lancementEnAttente?: Date | null;
  debut?: Date | null;
  releves?: ReleveLu[];
  fin?: { le: Date; echec: boolean } | null;
  maintenant: Date;
}): Avancement {
  return avancementDeCollecte({
    etapes: ETAPES,
    lancementEnAttente: entree.lancementEnAttente ?? null,
    debut: entree.debut ?? null,
    releves: entree.releves ?? [],
    fin: entree.fin ?? null,
    maintenant: entree.maintenant,
    peremptionMinutes: 30,
  });
}

describe("l'avancement d'une collecte, tiré de ses traces", () => {
  it("suit une collecte du clic à sa fin, étape par étape, et dit ce qu'elle a conclu", () => {
    // Given une base où aucune collecte n'a jamais commencé
    expect(suivre({ maintenant: CLIC })).toEqual({ etat: "aucune" });

    // When une opératrice clique, et que le début n'est pas encore écrit
    // Then la collecte est déjà en cours, sur sa première étape : l'écran rendu juste après
    // le clic ne doit pas dire la précédente terminée
    expect(suivre({ lancementEnAttente: CLIC, maintenant: CLIC })).toEqual({
      etat: "en-cours",
      depuis: CLIC,
      rang: 1,
      total: 5,
      titre: "Lecture du référentiel",
      suivant: "Lecture de GitHub",
    });

    // When le référentiel est lu et que GitHub a ouvert son relevé
    const enLecture: ReleveLu[] = [
      { provider: "espace-membre", termine: true, statut: "OK" },
      { provider: "github", termine: false, statut: "FAILED" },
    ];
    // Then l'étape en cours est celle du premier système dont le relevé n'est pas clos
    expect(suivre({ debut: DEBUT, releves: enLecture, maintenant: aSecondes(20) })).toMatchObject({
      etat: "en-cours",
      rang: 2,
      titre: "Lecture de GitHub",
      suivant: "Lecture de Notion",
    });

    // When tous les systèmes sont lus mais que la fin n'est pas écrite
    const tousLus: ReleveLu[] = [
      { provider: "espace-membre", termine: true, statut: "OK" },
      { provider: "github", termine: true, statut: "OK" },
      { provider: "notion", termine: true, statut: "PARTIAL" },
      { provider: "scalingo", termine: true, statut: "SKIPPED" },
    ];
    // Then reste le rapprochement et les constats, qu'aucun relevé ne trace
    expect(suivre({ debut: DEBUT, releves: tousLus, maintenant: aSecondes(150) })).toMatchObject({
      etat: "en-cours",
      rang: 5,
      titre: "Rapprochement et constats",
      suivant: null,
    });

    // When la fin est écrite
    // Then la collecte est terminée, à l'heure de sa fin, et chaque système est rangé sous ce
    // qu'il a rendu : un système non lu faute de credential n'est pas un échec
    expect(
      suivre({
        debut: DEBUT,
        releves: tousLus,
        fin: { le: FIN, echec: false },
        maintenant: aSecondes(200),
      }),
    ).toEqual({
      etat: "terminee",
      le: FIN,
      echec: false,
      lus: 3,
      partiels: ["Notion"],
      enEchec: [],
      nonLus: ["Scalingo"],
    });
  });

  it("ne laisse ni un lancement perdu ni une collecte sans fin tourner à l'écran pour toujours", () => {
    const terminee: ReleveLu[] = [
      { provider: "espace-membre", termine: true, statut: "OK" },
      { provider: "github", termine: true, statut: "FAILED" },
    ];

    // Given un lancement dont le début ne s'est jamais écrit, trois minutes plus tard
    // Then l'écran revient à la dernière collecte qui a commencé, ici terminée en échec
    expect(
      suivre({
        lancementEnAttente: CLIC,
        debut: DEBUT,
        releves: terminee,
        fin: { le: FIN, echec: true },
        maintenant: new Date(CLIC.getTime() + 3 * 60_000),
      }),
    ).toMatchObject({ etat: "terminee", echec: true, enEchec: ["GitHub"], lus: 1 });

    // Given une collecte commencée il y a quarante minutes et jamais close, conteneur
    // redémarré en cours de route
    // Then elle est tenue pour interrompue, et non pour en cours
    expect(
      suivre({
        debut: DEBUT,
        releves: [{ provider: "espace-membre", termine: false, statut: "FAILED" }],
        maintenant: aSecondes(40 * 60),
      }),
    ).toEqual({ etat: "interrompue", depuis: DEBUT });
  });

  it("compte chaque relevé depuis la fin du précédent de la même collecte, et jamais d'une collecte à l'autre", () => {
    // Given deux collectes : celle de la nuit, close, et celle de l'après-midi, dont le
    // référentiel a pris quarante secondes, GitHub vingt, et Notion encore en lecture. Les
    // relevés d'une collecte portent tous sa date de début, et arrivent dans le désordre
    const VEILLE = new Date("2026-11-19T02:00:00.000Z");
    const durees = dureesDesReleves([
      { id: "notion", startedAt: DEBUT, finishedAt: null },
      { id: "github", startedAt: DEBUT, finishedAt: aSecondes(60) },
      { id: "referentiel", startedAt: DEBUT, finishedAt: aSecondes(40) },
      { id: "nuit-github", startedAt: VEILLE, finishedAt: new Date(VEILLE.getTime() + 90_000) },
      {
        id: "nuit-referentiel",
        startedAt: VEILLE,
        finishedAt: new Date(VEILLE.getTime() + 30_000),
      },
    ]);

    // Then le premier relevé compte depuis le début de sa collecte, chacun des suivants
    // depuis la fin du précédent, un relevé ouvert n'a pas encore de durée, et la nuit se
    // compte à part
    expect(Object.fromEntries(durees)).toEqual({
      referentiel: 40_000,
      github: 20_000,
      notion: null,
      "nuit-referentiel": 30_000,
      "nuit-github": 60_000,
    });
  });
});
