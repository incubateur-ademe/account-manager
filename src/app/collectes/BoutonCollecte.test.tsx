// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Aucune case cochée vaut une collecte de tous les systèmes. React remet le formulaire à
 * zéro à la fin de l'action, refus compris : un choix perdu là ferait partir une collecte
 * complète au clic suivant, sans que personne ne l'ait demandée.
 */

const REFUS = "Une collecte est déjà en cours.";

vi.mock("./actions", () => ({
  lancerCollecte: vi.fn(() => Promise.resolve({ erreur: REFUS })),
}));

const { lancerCollecte } = await import("./actions");
const { BoutonCollecte } = await import("./BoutonCollecte");

afterEach(cleanup);

const SYSTEMES = [
  { cle: "github", nom: "GitHub" },
  { cle: "notion", nom: "Notion" },
  { cle: "scaleway", nom: "Scaleway" },
];

describe("les systèmes choisis pour une collecte", () => {
  it("part avec les cases cochées, et les renvoie telles quelles après un refus", async () => {
    // Given deux systèmes cochés, et un troisième coché puis décoché
    render(<BoutonCollecte enCours={false} systemes={SYSTEMES} />);
    const utilisateur = userEvent.setup();
    for (const nom of ["GitHub", "Notion", "Scaleway", "Scaleway"]) {
      await utilisateur.click(screen.getByLabelText(nom));
    }

    // When le serveur refuse, deux fois de suite
    for (const envois of [1, 2]) {
      await utilisateur.click(screen.getByRole("button", { name: "Lancer une collecte" }));
      expect(await screen.findByText(REFUS)).toBeDefined();
      expect(vi.mocked(lancerCollecte)).toHaveBeenCalledTimes(envois);

      // Then le choix est parti, et il est encore coché
      const envoye = vi.mocked(lancerCollecte).mock.calls[envois - 1]?.[1];
      expect(envoye?.getAll("systeme")).toEqual(["github", "notion"]);
      await vi.waitFor(() => {
        const formulaire = screen.getByLabelText("GitHub").closest("form") as HTMLFormElement;
        expect(new FormData(formulaire).getAll("systeme")).toEqual(["github", "notion"]);
      });
    }
  });
});
