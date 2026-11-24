// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Les actions serveur remontent jusqu'à `next-auth`, une chaîne que jsdom ne résout pas :
 * le double la coupe à sa racine.
 */
vi.mock("./actions", () => ({ rattacherDesRessources: vi.fn(), detacherRessource: vi.fn() }));

const { ChoisirUneRessource } = await import("./Rattachement");

const GROUPES = [
  {
    systeme: "MonServiceSécurisé",
    ressources: [{ id: "mss-617", libelle: "[617] ADEME / Que faire de mes objets et déchets" }],
  },
  {
    systeme: "Scaleway",
    ressources: [
      { id: "scw-qfdmod", libelle: "Groupe qfdmod-admin" },
      { id: "scw-tacct", libelle: "Groupe tacct-admin" },
    ],
  },
  {
    systeme: "Scalingo",
    ressources: [
      { id: "scl-qfdmod", libelle: "qfdmod-prod, osc-fr1" },
      { id: "scl-tacct", libelle: "tacct, osc-fr1" },
    ],
  },
];

afterEach(cleanup);

function liste(): HTMLSelectElement {
  return screen.getByLabelText("Autre ressource");
}

/** Les ressources qu'on peut choisir, sans l'option d'invite. */
function proposees(): (string | null)[] {
  return within(liste())
    .getAllByRole("option")
    .filter((option) => !(option as HTMLOptionElement).disabled)
    .map((option) => option.textContent);
}

function invite(): string | null {
  return (
    within(liste())
      .getAllByRole("option")
      .find((option) => (option as HTMLOptionElement).disabled)?.textContent ?? null
  );
}

describe("le choix d'une autre ressource à rattacher", () => {
  it("se restreint par système et par nom, et ne garde jamais un choix que le filtre masque", async () => {
    const utilisateur = userEvent.setup();
    render(<ChoisirUneRessource ghid="qfdmod" groupes={GROUPES} />);
    const systeme = screen.getByLabelText("Système");
    const nom = screen.getByLabelText("Nom de la ressource");

    // Given tous les systèmes : tout est proposé, et rien n'est choisi d'avance
    expect(proposees()).toHaveLength(5);
    expect(liste().value).toBe("");

    // When on choisit Scaleway, puis on cherche un fragment écrit en capitales
    await utilisateur.selectOptions(systeme, "Scaleway");
    expect(proposees()).toEqual(["Groupe qfdmod-admin", "Groupe tacct-admin"]);
    await utilisateur.type(nom, "QFDMOD");

    // Then seul le groupe qui le contient reste, bien que son libellé commence par « Groupe »
    expect(proposees()).toEqual(["Groupe qfdmod-admin"]);
    await utilisateur.selectOptions(liste(), "scw-qfdmod");
    expect(liste().value).toBe("scw-qfdmod");

    // When on passe à Scalingo, qui ne contient pas ce groupe
    await utilisateur.selectOptions(systeme, "Scalingo");

    // Then la recherche tient toujours, et le groupe masqué n'est plus choisi
    expect(proposees()).toEqual(["qfdmod-prod, osc-fr1"]);
    expect(liste().value).toBe("");

    // When rien ne correspond, l'invite le dit
    await utilisateur.clear(nom);
    await utilisateur.type(nom, "inconnue");
    expect(proposees()).toEqual([]);
    expect(invite()).toBe("Aucune ressource ne correspond");

    // When on revient à tous les systèmes et qu'on cherche sans accent
    await utilisateur.selectOptions(systeme, "");
    await utilisateur.clear(nom);
    await utilisateur.type(nom, "dechets");

    // Then le service dont le nom en porte un est retrouvé
    expect(proposees()).toEqual(["[617] ADEME / Que faire de mes objets et déchets"]);
    expect(invite()).toBe("Choisir une ressource");

    // Then seule la ressource part avec le formulaire, les deux filtres restent à l'écran
    expect(liste().getAttribute("name")).toBe("resourceId");
    expect(systeme.getAttribute("name")).toBeNull();
    expect(nom.getAttribute("name")).toBeNull();
  });
});
