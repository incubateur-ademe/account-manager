import { describe, expect, it } from "vitest";

import { MODELE } from "@/app/modeles/redaction";
import {
  CLE_INCUBATEUR,
  cleDEtape,
  type EtapeDeModele,
  etapesDepuisModeles,
  type ModeleDePlan,
} from "@/core/modele-plan";

import { etapesDejaDemandees } from "./doublons";

const etape = (titre: string, over: Partial<EtapeDeModele> = {}): EtapeDeModele => ({
  cle: cleDEtape(titre),
  position: 1,
  titre,
  marcheASuivre: null,
  lien: null,
  critere: "Le geste est constaté",
  risque: "LOW",
  acteur: "OPERATOR",
  controleur: null,
  saisie: null,
  saisieIllisible: false,
  acces: null,
  accesIllisible: false,
  delai: null,
  responsable: null,
  nature: "ACTION",
  sens: "ENTRY",
  ...over,
});

const incubateur = (startupsPeuventCompleter: boolean): ModeleDePlan => ({
  proprietaire: CLE_INCUBATEUR,
  startupsPeuventCompleter,
  etapes: [etape("Signer la charte"), etape("Présenter l'équipe")],
});

// Trois étapes, dont deux que l'incubateur demande déjà. L'une d'elles pose ici un
// second regard que l'exemplaire de l'incubateur n'attend pas.
const friche: ModeleDePlan = {
  proprietaire: "suivi-de-friche",
  startupsPeuventCompleter: false,
  etapes: [
    etape("Donner l'accès à la production"),
    etape("Présenter l'équipe", { controleur: "OPERATOR" }),
    etape("Signer la charte"),
  ],
};

// Une autre startup qui redemande elle aussi la charte : son doublon ne regarde pas
// l'écran de la première.
const sols: ModeleDePlan = {
  proprietaire: "cartographie-sols",
  startupsPeuventCompleter: false,
  etapes: [etape("Signer la charte")],
};

describe("ce que le modèle d'une startup déclare sans que cela entre dans un plan", () => {
  it("nomme les étapes que l'incubateur demande déjà, et le second regard qu'elles perdent", () => {
    // Given un moment que l'incubateur ouvre aux startups
    const ouvert = etapesDepuisModeles({
      modeles: [sols, friche, incubateur(true)],
    });

    // When l'écran du modèle de la startup demande ce qui ne serait pas retenu
    const dejaDemandees = etapesDejaDemandees(ouvert, "suivi-de-friche");

    // Then les deux étapes redemandées sont nommées, pas celle qui lui est propre, et le
    // second regard que l'exemplaire de l'incubateur ne reprend pas se signale
    expect(dejaDemandees).toEqual([
      { titre: "Présenter l'équipe", sansControle: true },
      { titre: "Signer la charte", sansControle: false },
    ]);

    // Then le doublon d'une autre startup reste sur son propre écran
    expect(etapesDejaDemandees(ouvert, "cartographie-sols")).toEqual([
      { titre: "Signer la charte", sansControle: false },
    ]);

    // Then la phrase dit quel exemplaire entre dans les plans, et ne parle du
    // contrôle que quand il est perdu
    expect(MODELE.dejaDemandee("Présenter l'équipe", true)).toBe(
      "« Présenter l'équipe » est déjà demandée par l'incubateur, sans le contrôle prévu ici. Seul son exemplaire entre dans les plans.",
    );
    expect(MODELE.dejaDemandee("Signer la charte", false)).not.toMatch(/contrôle/u);

    // Given le même moment, fermé aux startups : leurs étapes sont neutralisées avant
    // toute comparaison, et l'alerte de fermeture le dit déjà avec leur nombre
    const ferme = etapesDepuisModeles({
      modeles: [friche, incubateur(false)],
    });

    // Then aucune n'est annoncée comme doublon, ce qui dirait deux raisons pour une
    expect(ferme.ecartees.map(({ raison }) => raison)).toEqual([
      "non-autorise",
      "non-autorise",
      "non-autorise",
    ]);
    expect(etapesDejaDemandees(ferme, "suivi-de-friche")).toEqual([]);
  });
});
