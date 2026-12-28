import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { profilsDesDernieresArrivees } from "@/lib/dossier";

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
