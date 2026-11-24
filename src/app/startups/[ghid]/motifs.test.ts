import { describe, expect, it } from "vitest";

import { ANCRE_ANCIENS, motifsDeLaStartup } from "./motifs";

const RIEN = {
  ghid: "suivi-de-friche",
  horsEquipe: 0,
  isoles: 0,
  anciensAvecAcces: 0,
  constats: { personnes: 0, types: [], gravites: [] },
  incertains: 0,
};

describe("ce que la fiche d'une startup demande de faire", () => {
  it("ne dit rien d'une startup sans écart, et nomme chaque écart avec l'écran où il se traite", () => {
    // Given une startup où rien n'appelle de geste
    // Then le bloc ne rend aucun motif, donc ne paraît pas
    expect(motifsDeLaStartup(RIEN)).toEqual([]);

    // Given une startup qui cumule les quatre écarts : deux personnes hors de l'équipe et
    // un compte isolé sur ses services, trois anciens qui gardent un accès, trois constats
    // ouverts sur deux membres dont un grave, et deux comptes rattachés sans preuve
    const motifs = motifsDeLaStartup({
      ghid: "suivi-de-friche",
      horsEquipe: 2,
      isoles: 1,
      anciensAvecAcces: 3,
      constats: {
        personnes: 2,
        types: [
          { titre: "Startups terminées", nombre: 2 },
          { titre: "Accès échu", nombre: 1 },
        ],
        gravites: ["MEDIUM", "HIGH", "MEDIUM"],
      },
      incertains: 2,
    });

    // Then les accès de trop viennent d'abord, la file des constats ensuite, et la
    // confirmation des rapprochements en dernier
    expect(motifs.map((motif) => motif.cle)).toEqual([
      "hors-equipe",
      "anciens",
      "constats",
      "incertains",
    ]);

    // Then chaque motif annonce un fait compté et mène là où il se traite
    expect(motifs.map((motif) => [motif.titre, motif.lien?.href])).toEqual([
      [
        "2 personnes hors de l'équipe et 1 compte isolé ont accès à ses services.",
        "/startups/suivi-de-friche/services",
      ],
      ["3 anciens membres gardent des accès.", `#${ANCRE_ANCIENS}`],
      ["3 constats ouverts sur 2 de ses membres.", "/constats"],
      ["2 comptes de ses membres sont rattachés sans preuve.", "/comptes-isoles"],
    ]);
    expect(motifs[2]?.description).toBe("Startups terminées (2), Accès échu (1).");

    // Then le bloc des constats prend la gravité du plus grave d'entre eux
    expect(motifs[2]?.severite).toBe("error");
    expect(
      motifsDeLaStartup({
        ...RIEN,
        constats: {
          personnes: 1,
          types: [{ titre: "Startups terminées", nombre: 1 }],
          gravites: ["MEDIUM"],
        },
      })[0]?.severite,
    ).toBe("warning");

    // Then un seul de chaque s'accorde au singulier
    expect(
      motifsDeLaStartup({ ...RIEN, isoles: 1, anciensAvecAcces: 1, incertains: 1 }).map(
        (motif) => motif.titre,
      ),
    ).toEqual([
      "1 compte isolé a accès à ses services.",
      "1 ancien membre garde des accès.",
      "1 compte de ses membres est rattaché sans preuve.",
    ]);
  });
});
