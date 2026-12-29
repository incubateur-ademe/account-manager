import { describe, expect, it } from "vitest";
import {
  AUCUN_CHOIX,
  accesAStocker,
  cleDAccesDeProfil,
  type EtapeAAcces,
  lireAccesDEtape,
  lireChoixDAcces,
  profilsDesEtapes,
  profilsRetenus,
  retraitCouvert,
} from "@/core/acces-modele";

const MEMBRE = { organisation: "incubateur-exemple", role: "member" };
const ADMIN = { organisation: "incubateur-exemple", role: "admin" };

describe("l'accès porté par une étape de modèle", () => {
  it("se relit tel qu'il a été stocké, et refuse ce qui ne correspond pas au sens de l'étape", () => {
    const ouvert = { system: "github", scope: MEMBRE, expiresInDays: 90 };
    expect(lireAccesDEtape("ENTRY", ouvert)).toEqual({
      sens: "ENTRY",
      systeme: "github",
      scope: MEMBRE,
      expiresInDays: 90,
    });
    expect(lireAccesDEtape("ENTRY", { system: "github", scopeAChoisir: true })).toMatchObject({
      systeme: "github",
      scope: null,
    });
    expect(lireAccesDEtape("EXIT", {})).toEqual({ sens: "EXIT", systeme: null });
    expect(lireAccesDEtape("EXIT", { system: "notion" })).toEqual({
      sens: "EXIT",
      systeme: "notion",
    });

    const allersRetours = [
      ["ENTRY", ouvert],
      ["ENTRY", { system: "github", scopeAChoisir: true }],
      ["EXIT", {}],
      ["EXIT", { system: "notion" }],
    ] as const;
    for (const [sens, brut] of allersRetours) {
      const lu = lireAccesDEtape(sens, brut);
      expect(lu && accesAStocker(lu)).toEqual(brut);
    }

    for (const sens of ["ENTRY", "EXIT", "NEUTRAL"] as const) {
      expect(lireAccesDEtape(sens, null)).toBeNull();
    }
    expect(() => lireAccesDEtape("NEUTRAL", { system: "github" })).toThrow(/étape neutre/);
    expect(() => lireAccesDEtape("ENTRY", { system: "github" })).toThrow();
    expect(() =>
      lireAccesDEtape("ENTRY", { system: "github", scope: MEMBRE, scopeAChoisir: true }),
    ).toThrow();
    expect(() => lireAccesDEtape("EXIT", { system: "github", scope: MEMBRE })).toThrow();
  });

  it("s'ouvre avec le scope du modèle, sinon avec celui choisi, et signale celui qui manque", () => {
    const etapes: EtapeAAcces[] = [
      {
        cle: "fixe",
        titre: "Ouvrir GitHub",
        acces: { sens: "ENTRY", systeme: "github", scope: MEMBRE, expiresInDays: 30 },
      },
      {
        cle: "libre",
        titre: "Ouvrir la forge",
        acces: { sens: "ENTRY", systeme: "github", scope: null },
      },
      { cle: "sortie", titre: "Couper Notion", acces: { sens: "EXIT", systeme: "notion" } },
    ];

    const sansChoix = profilsDesEtapes(etapes, AUCUN_CHOIX);
    expect(sansChoix.profils).toEqual([
      {
        key: "etape:fixe",
        label: "Ouvrir GitHub",
        accesses: [{ system: "github", scope: MEMBRE, expiresInDays: 30 }],
      },
    ]);
    expect(sansChoix.sansScope).toHaveLength(1);
    expect(JSON.stringify(sansChoix.sansScope)).toContain("Ouvrir la forge");

    const avecChoix = profilsDesEtapes(etapes, {
      ...AUCUN_CHOIX,
      scopes: [
        { etape: "libre", scope: ADMIN },
        { etape: "fixe", scope: ADMIN },
      ],
    });
    expect(avecChoix.sansScope).toEqual([]);
    expect(avecChoix.profils.map(({ key, accesses }) => [key, accesses[0]?.scope])).toEqual([
      ["etape:fixe", MEMBRE],
      ["etape:libre", ADMIN],
    ]);
  });

  it("couvre le retrait d'un système seulement quand une sortie le vise ou les vise tous", () => {
    const sortie = (systeme: string | null): EtapeAAcces => ({
      cle: "sortie",
      titre: "Couper",
      acces: { sens: "EXIT", systeme },
    });
    const entree: EtapeAAcces = {
      cle: "entree",
      titre: "Ouvrir",
      acces: { sens: "ENTRY", systeme: "github", scope: MEMBRE },
    };
    expect(retraitCouvert([sortie("github")], "github")).toBe(true);
    expect(retraitCouvert([sortie("github")], "notion")).toBe(false);
    expect(retraitCouvert([sortie(null)], "notion")).toBe(true);
    expect(retraitCouvert([entree], "github")).toBe(false);
    expect(retraitCouvert([], "github")).toBe(false);
  });
});

describe("les choix figés à l'application d'un modèle", () => {
  it("ne retiennent d'un profil que les accès cochés, au scope près", () => {
    const profils = [
      {
        key: "developpeur",
        label: "Développeur",
        accesses: [
          { system: "github", scope: MEMBRE },
          { system: "github", scope: ADMIN },
          { system: "notion", scope: {} },
        ],
      },
      { key: "coach", label: "Coach", accesses: [{ system: "notion", scope: {} }] },
    ];
    const retenus = (choix: typeof AUCUN_CHOIX) =>
      profilsRetenus(profils, choix).flatMap(({ key, accesses }) =>
        accesses.map(({ system, scope }) => ({ key, system, scope })),
      );

    expect(retenus(AUCUN_CHOIX)).toEqual([]);
    expect(
      retenus({
        ...AUCUN_CHOIX,
        acces: [
          {
            profil: "developpeur",
            systeme: "github",
            scope: { role: "admin", organisation: "incubateur-exemple" },
          },
          { profil: "coach", systeme: "notion", scope: {} },
        ],
      }),
    ).toEqual([
      { key: "developpeur", system: "github", scope: ADMIN },
      { key: "coach", system: "notion", scope: {} },
    ]);

    const cle = cleDAccesDeProfil("developpeur", "github", MEMBRE);
    expect(cleDAccesDeProfil("developpeur", "github", ADMIN)).not.toBe(cle);
    expect(cleDAccesDeProfil("coach", "github", MEMBRE)).not.toBe(cle);
    expect(
      cleDAccesDeProfil("developpeur", "github", {
        role: "member",
        organisation: "incubateur-exemple",
      }),
    ).toBe(cle);
  });

  it("se relisent depuis la base, et une forme inattendue se refuse", () => {
    const choix = {
      acces: [{ profil: "developpeur", systeme: "github", scope: MEMBRE }],
      scopes: [{ etape: "libre", scope: ADMIN }],
      retraits: ["grant-1"],
    };
    expect(lireChoixDAcces(null)).toEqual(AUCUN_CHOIX);
    expect(lireChoixDAcces(choix)).toEqual(choix);
    expect(() => lireChoixDAcces({ ...choix, autre: true })).toThrow();
    expect(() => lireChoixDAcces({ ...choix, retraits: "grant-1" })).toThrow();
  });
});
