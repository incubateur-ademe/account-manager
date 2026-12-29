import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { profilsDesDernieresArrivees } from "@/lib/dossier";
import { etapesDeclarees } from "@/lib/modele-plan";

/**
 * Contre une vraie base : la dernière arrivée se choisit par le tri et le `distinct` du
 * moteur, qu'un double devrait réécrire pour les honorer.
 */

const jour = (date: string) => new Date(`${date}T12:00:00.000Z`);

describe("les profils proposés au départ", () => {
  it("sont ceux de la dernière arrivée close de chaque personne", async () => {
    // Given une personne revenue après un premier passage, dont l'arrivée la plus récente
    // est écrite en premier
    const revenue = await prisma.person.create({
      data: { username: "nour.exemple", fullname: "Nour Exemple", source: "BETA" },
    });
    await prisma.accessCase.createMany({
      data: [
        {
          personId: revenue.id,
          kind: "ONBOARDING",
          state: "DONE",
          closedAt: jour("2026-06-01"),
          profileKeys: ["developpeur", "membre"],
        },
        {
          personId: revenue.id,
          kind: "ONBOARDING",
          state: "DONE",
          closedAt: jour("2025-01-15"),
          profileKeys: ["bizdev"],
        },
        // Une clôture d'avant la date de clôture : elle n'en porte pas
        { personId: revenue.id, kind: "ONBOARDING", state: "DONE" },
        // Un départ clos et une arrivée annulée, tous deux plus récents
        {
          personId: revenue.id,
          kind: "OFFBOARDING",
          state: "DONE",
          closedAt: jour("2026-09-01"),
          profileKeys: ["designer"],
        },
        {
          personId: revenue.id,
          kind: "ONBOARDING",
          state: "CANCELLED",
          closedAt: jour("2026-10-01"),
          profileKeys: ["data"],
        },
      ],
    });

    // Given une personne arrivée sans profil, et une autre dont l'arrivée court encore
    const sansProfil = await prisma.person.create({
      data: { username: "sacha.exemple", fullname: "Sacha Exemple", source: "BETA" },
    });
    await prisma.accessCase.create({
      data: {
        personId: sansProfil.id,
        kind: "ONBOARDING",
        state: "DONE",
        closedAt: jour("2026-03-01"),
      },
    });
    const enCours = await prisma.person.create({
      data: { username: "alix.exemple", fullname: "Alix Exemple", source: "BETA" },
    });
    await prisma.accessCase.create({
      data: {
        personId: enCours.id,
        kind: "ONBOARDING",
        state: "CONFIRMED",
        profileKeys: ["developpeur"],
      },
    });

    // When on lit les trois d'un coup, comme le fait la fiche d'une startup
    const profils = await profilsDesDernieresArrivees([revenue.id, sansProfil.id, enCours.id]);

    // Then chacune a les siens, et une arrivée inconnue se distingue d'une arrivée sans profil
    expect(profils.get(revenue.id)).toEqual(["developpeur", "membre"]);
    expect(profils.get(sansProfil.id)).toEqual([]);
    expect(profils.has(enCours.id)).toBe(false);
  });
});

describe("les étapes des profils d'un dossier", () => {
  it("viennent des modèles de ses profils, pour le moment du plan et eux seuls", async () => {
    // Given une personne sans startup, et des modèles pour l'incubateur et trois profils
    const personne = await prisma.person.create({
      data: { username: "lou.exemple", fullname: "Lou Exemple", source: "BETA" },
    });
    const semer = (ownerKey: string, kind: "ONBOARDING" | "OFFBOARDING", key: string) =>
      prisma.planTemplate.create({
        data: {
          ownerKey,
          kind,
          steps: {
            create: {
              key,
              position: 0,
              title: key,
              doneWhen: "C'est constaté.",
              direction: kind === "ONBOARDING" ? "ENTRY" : "EXIT",
            },
          },
        },
      });
    await semer("*incubateur", "OFFBOARDING", "passation");
    await semer("*profil:developpeur", "OFFBOARDING", "revoquer-les-secrets");
    await semer("*profil:developpeur", "ONBOARDING", "ouvrir-le-poste");
    await semer("*profil:bizdev", "OFFBOARDING", "transmettre-les-contacts");
    await semer("*profil:designer", "OFFBOARDING", "ranger-les-maquettes");

    // When on lit le départ d'un dossier qui porte deux de ces profils
    const { origines } = await etapesDeclarees(personne.id, "OFFBOARDING", jour("2026-06-01"), [
      "bizdev",
      "developpeur",
    ]);

    // Then ni l'autre profil ni l'autre moment n'y entrent, et chaque étape garde son porteur
    expect(
      origines.map(({ origine, etapes }) => [origine, etapes.map(({ label }) => label)]),
    ).toEqual([
      ["modele:incubateur", ["passation"]],
      ["modele:profil:bizdev", ["transmettre-les-contacts"]],
      ["modele:profil:developpeur", ["revoquer-les-secrets"]],
    ]);
  });
});
