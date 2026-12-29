// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EtapeFigee } from "./EtapeOperateur";

vi.mock("./actions", () => ({
  pointerEtape: vi.fn(() => Promise.resolve(null)),
  validerEtape: vi.fn(() => Promise.resolve(null)),
}));

const { EtapeOperateur } = await import("./EtapeOperateur");

afterEach(cleanup);

function etape(capability: string): EtapeFigee {
  return {
    id: capability,
    label: `Étape ${capability}`,
    systemKey: "manuel",
    capability,
    idempotencyKey: `cle-${capability}`,
    tier: "manual",
    riskLevel: "LOW",
    state: "PENDING",
    validation: "NONE",
    expectedActor: "OPERATOR",
    validationBy: null,
    declaredBy: null,
    validatedBy: null,
    validatedAt: null,
    validationNote: null,
    manual: null,
    reponse: null,
    lastError: null,
    executedAt: null,
    grantExpiresAt: null,
  };
}

describe("les constats proposés au pointage", () => {
  it("suivent le sens de chaque étape d'un même plan", () => {
    // Given un plan qui ouvre un accès, en retire un autre et porte une étape neutre
    render(
      <ul>
        {["grant", "revoke", "neutral"].map((capability) => (
          <EtapeOperateur
            key={capability}
            etape={etape(capability)}
            saisie={null}
            voie={null}
            pointable
            etatPlan="EXECUTING"
            declarant={{ role: null, operateur: true }}
            valideur={{ username: "camille.exemple", role: "OPERATOR" }}
          />
        ))}
      </ul>,
    );

    // When on lit les issues que chaque étape propose
    const issues = (capability: string) => {
      const ligne = screen.getByText(`Étape ${capability}`).closest("li") as HTMLElement;
      return within(ligne)
        .getAllByRole("option", { hidden: true })
        .map((option) => (option as HTMLOptionElement).value);
    };

    // Then seul le constat du sens de l'étape s'y trouve
    expect(issues("grant")).toContain("deja-present");
    expect(issues("grant")).not.toContain("deja-absent");
    expect(issues("revoke")).toContain("deja-absent");
    expect(issues("revoke")).not.toContain("deja-present");

    // Then l'étape neutre n'en propose aucun, et se déclare toujours faite ou écartée
    expect(issues("neutral")).not.toContain("deja-present");
    expect(issues("neutral")).not.toContain("deja-absent");
    expect(issues("neutral")).toEqual(expect.arrayContaining(["fait", "ignoree"]));
  });
});
