import { describe, expect, it } from "vitest";
import { lireScopeSaisi, scopeEnTexte } from "@/core/scope-saisi";

describe("la saisie d'un scope", () => {
  it("se lit une clé par ligne, se réécrit à l'identique, et refuse ce qui n'est pas un objet", () => {
    const github = { organisation: "incubateur-exemple", role: "member" };
    expect(lireScopeSaisi("organisation: incubateur-exemple\nrole: member")).toEqual(github);
    expect(scopeEnTexte(github)).toBe("organisation: incubateur-exemple\nrole: member");
    expect(lireScopeSaisi(scopeEnTexte(github))).toEqual(github);

    const imbrique = { nature: "application", applications: ["annuaire", "carte"], jours: 90 };
    expect(lireScopeSaisi(scopeEnTexte(imbrique))).toEqual(imbrique);

    expect(lireScopeSaisi("  \n ")).toEqual({});
    expect(scopeEnTexte({})).toBe("");

    for (const illisible of ["- member\n- admin", "member", "42", "organisation: [ouvert"]) {
      expect(lireScopeSaisi(illisible), illisible).toBeNull();
    }
  });
});
