// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const doubles = vi.hoisted(() => ({ appliquer: vi.fn() }));

vi.mock("@/app/dossiers/actions", () => ({ appliquerModele: doubles.appliquer }));

const { ChoixDesAcces } = await import("./ChoixDesAcces");

afterEach(cleanup);

const DEMANDE = { templateId: "modele-1", quittee: "suivi-de-friche", rejointe: null };

describe("Le choix des accès d'un modèle libre", () => {
  it("ne coche rien, distingue l'accès de la startup quittée, et n'envoie que ce qui est coché", async () => {
    doubles.appliquer.mockResolvedValue({ erreur: "Un des accès choisis n'est plus proposé." });
    render(
      <ChoixDesAcces
        username="lou.exemple"
        demande={DEMANDE}
        profils={["developpeur"]}
        scopes={[{ etape: "e1", titre: "Ouvrir l'organisation", systeme: "GitHub", formes: [] }]}
        accesDeProfil={[
          {
            cle: "developpeur:github",
            profil: "Développement",
            systeme: "GitHub",
            scope: "role: member",
            dejaPresent: true,
          },
        ]}
        retraits={[
          {
            id: "grant-friche",
            systeme: "Scalingo",
            ressource: "friche",
            role: "collaborator",
            compte: "lou",
            rattache: true,
          },
          {
            id: "grant-autre",
            systeme: "Scalingo",
            ressource: "autre",
            role: "owner",
            compte: "lou",
            rattache: false,
          },
        ]}
      />,
    );

    const cases = screen.getAllByRole<HTMLInputElement>("checkbox");
    expect(cases.map((une) => une.checked)).toEqual([false, false, false]);
    expect(screen.getByLabelText(/GitHub, profil Développement.*déjà présent/)).toBeTruthy();
    expect(screen.getByText("Accès de la startup quittée")).toBeTruthy();
    expect(screen.getByText("Autres accès de la personne")).toBeTruthy();

    await userEvent.type(screen.getByLabelText(/Ouvrir l'organisation \(GitHub\)/), "role: admin");
    await userEvent.click(screen.getByLabelText(/Scalingo, friche/));
    await userEvent.click(screen.getByRole("button", { name: "Ouvrir le dossier" }));

    expect((await screen.findByRole("alert")).textContent).toContain("n'est plus proposé");
    const envoi = doubles.appliquer.mock.calls[0]?.[1] as FormData;
    expect(Object.fromEntries(envoi)).toMatchObject({
      username: "lou.exemple",
      modele: "modele-1",
      quittee: "suivi-de-friche",
      choisi: "1",
      profil: "developpeur",
      "scope:e1": "role: admin",
    });
    expect(envoi.getAll("retrait")).toEqual(["grant-friche"]);
    expect(envoi.getAll("acces")).toEqual([]);
  });

  it("n'affiche aucune section d'ouverture quand le modèle ne fait que retirer", () => {
    render(
      <ChoixDesAcces
        username="lou.exemple"
        demande={DEMANDE}
        profils={[]}
        scopes={[]}
        accesDeProfil={[]}
        retraits={[
          {
            id: "grant-friche",
            systeme: "Scalingo",
            ressource: "friche",
            role: "collaborator",
            compte: "lou",
            rattache: true,
          },
        ]}
      />,
    );
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Accès à retirer",
    ]);
    expect(screen.queryByText("Autres accès de la personne")).toBeNull();
  });
});
