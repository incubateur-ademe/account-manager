import { describe, expect, it } from "vitest";

import { MENU_OPERATEUR } from "./Navigation";

/**
 * Le découpage du menu est une décision, pas un reste de l'ordre d'écriture des écrans.
 *
 * Treize entrées à plat rendaient l'en-tête illisible. L'état des lieux vient maintenant en tête,
 * et le reste vit derrière trois menus. Rien ne tiendrait ce choix sans ce test : une entrée
 * ajoutée à la fin, sans y penser, le déferait.
 */
describe("ce que le menu montre d'abord", () => {
  it("ouvre sur l'état des lieux, et range le reste derrière trois menus", () => {
    // Given le menu tel qu'un opérateur le voit, une entrée directe par son adresse et un menu par
    // son nom et les adresses qu'il ouvre
    const forme = MENU_OPERATEUR.map((entree) =>
      "href" in entree ? entree.href : [entree.text, entree.liens.map(({ href }) => href)],
    );

    // Then l'état des lieux ouvre le menu, l'équipe par ses startups avant ses personnes, et
    // l'administration le ferme
    expect(forme).toEqual([
      "/",
      ["Équipes", ["/startups", "/personnes"]],
      "/systemes",
      ["Écarts", ["/constats", "/comptes-isoles", "/comptes-de-service", "/objets-possedes"]],
      ["Arrivées et départs", ["/dossiers", "/modeles"]],
      ["Administration", ["/collectes", "/journal", "/configuration"]],
    ]);
  });
});
