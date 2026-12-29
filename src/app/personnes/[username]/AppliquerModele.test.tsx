// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChoixDeProfils } from "@/ui/profils";

/** Les actions serveur tirent la session puis NextAuth, que jsdom ne sait pas résoudre. */
vi.mock("@/app/dossiers/actions", () => ({
  appliquerModele: () => Promise.resolve({}),
  ouvrirArrivee: () => Promise.resolve({}),
  ouvrirDepart: () => Promise.resolve({}),
}));

const { AppliquerModele, FormulaireModele } = await import(
  "@/app/personnes/[username]/AppliquerModele"
);

afterEach(cleanup);

const PROFILS: ChoixDeProfils = {
  etat: "lus",
  base: { cle: "base", libelle: "Base", ouvre: [], refus: [] },
  offerts: [{ cle: "developpeur", libelle: "Développeur", ouvre: [], refus: [] }],
  refuses: [],
};

const PROPRIETES = {
  username: "camille.exemple",
  modeles: [
    { id: "m1", nom: "Mobilité interne" },
    { id: "m2", nom: "Congé long" },
  ],
  startups: [
    { ghid: "alpha", nom: "Alpha", disparue: true },
    { ghid: "beta", nom: "Bêta", disparue: false },
  ],
  profils: PROFILS,
};

describe("appliquer un modèle depuis la fiche", () => {
  it("envoie le modèle, les deux startups et les profils choisis", () => {
    const { container } = render(<FormulaireModele {...PROPRIETES} />);
    const envoye = () => {
      const formulaire = container.querySelector("form");
      if (!formulaire) {
        throw new Error("Aucun formulaire rendu.");
      }
      return [...new FormData(formulaire)].filter(([nom]) => !nom.startsWith("$"));
    };

    expect(screen.getByText(/Les deux startups sont facultatives\./)).toBeTruthy();
    // Rien n'est choisi d'office : un modèle présélectionné s'appliquerait par un seul clic.
    expect(screen.getByLabelText<HTMLSelectElement>("Modèle").value).toBe("");
    expect(envoye()).toContainEqual(["quittee", ""]);

    // On quitte encore une startup que la collecte ne voit plus, on ne la rejoint pas.
    const proposees = (libelle: string) =>
      [...screen.getByLabelText<HTMLSelectElement>(libelle).options].slice(1).map((o) => o.text);
    expect(proposees("Startup quittée")).toEqual(["Alpha (disparue)", "Bêta"]);
    expect(proposees("Startup rejointe")).toEqual(["Bêta"]);

    fireEvent.change(screen.getByLabelText("Modèle"), { target: { value: "m2" } });
    fireEvent.change(screen.getByLabelText("Startup quittée"), { target: { value: "alpha" } });
    fireEvent.change(screen.getByLabelText("Startup rejointe"), { target: { value: "beta" } });
    fireEvent.click(screen.getByLabelText(/Développeur/));

    expect(envoye()).toEqual([
      ["username", "camille.exemple"],
      ["modele", "m2"],
      ["quittee", "alpha"],
      ["rejointe", "beta"],
      ["profil", "developpeur"],
    ]);
  });

  it("rend le geste inerte avec sa raison, sans monter le formulaire", () => {
    const raison = "Un départ est ouvert sur cette personne.";
    const { container } = render(<AppliquerModele {...PROPRIETES} empechement={raison} />);

    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Appliquer un modèle" }).disabled,
    ).toBe(true);
    expect(container.textContent).toContain(raison);
    expect(container.querySelector("form")).toBeNull();

    cleanup();
    const offert = render(<AppliquerModele {...PROPRIETES} empechement={null} />);
    expect(offert.container.querySelector("form")).not.toBeNull();
  });
});
