import { describe, expect, it } from "vitest";

import { assemblerLesServices } from "@/core/services-startup";
import type { MatchMethod } from "@/generated/prisma/enums";
import { NOMMAGE } from "@/lib/acces";
import { prisma } from "@/lib/db";

import { lireLesRessourcesRattachables, lireLesServicesDeLaStartup } from "./services-startup";

/**
 * Ce qu'une startup compte comme ses services, contre une vraie base.
 *
 * Trois vies se croisent : celle du rattachement, décidé et fermé par un opérateur, celle
 * du compte et celle de l'accès, constatées par la collecte. Le contenant se suit à
 * travers une relation. L'ordre, les libellés et les marques se tiennent plus bas, dans
 * `src/core/services-startup.test.ts`.
 */

const ARRIVEE = new Date("2026-03-01T02:00:00Z");
const DEPART = new Date("2026-10-15T02:00:00Z");

async function ressource(
  provider: string,
  externalId: string,
  label: string,
  parent?: string,
): Promise<string> {
  const creee = await prisma.resource.create({
    data: {
      provider,
      externalId,
      label,
      ...(parent
        ? { parent: { connect: { provider_externalId: { provider, externalId: parent } } } }
        : {}),
    },
    select: { id: true },
  });
  return creee.id;
}

async function compte(
  provider: string,
  externalId: string,
  personId: string | null,
  matchMethod: MatchMethod,
  disparu: Date | null = null,
): Promise<void> {
  await prisma.externalIdentity.create({
    data: {
      provider,
      externalId,
      handle: externalId,
      matchMethod,
      ...(personId ? { person: { connect: { id: personId } } } : {}),
      ...(disparu ? { vanishedAt: disparu } : {}),
    },
  });
}

async function acces(
  provider: string,
  compteExterne: string,
  ressourceExterne: string,
  role: string,
  disparu: Date | null = null,
): Promise<void> {
  await prisma.accessGrant.create({
    data: {
      role,
      firstSeenAt: ARRIVEE,
      ...(disparu ? { vanishedAt: disparu } : {}),
      externalIdentity: {
        connect: { provider_externalId: { provider, externalId: compteExterne } },
      },
      resource: {
        connect: { provider_externalId: { provider, externalId: ressourceExterne } },
      },
    },
  });
}

async function rattacher(
  resourceId: string,
  startupGhid: string,
  ferme: Date | null = null,
): Promise<void> {
  await prisma.resourceAssignment.create({
    data: {
      resourceId,
      startupGhid,
      createdBy: "operatrice",
      ...(ferme ? { endedAt: ferme, endedBy: "operatrice" } : {}),
    },
  });
}

describe("les services d'une startup, lus en base", () => {
  it("rend ce que la startup a rattaché et ce que ses contenants couvrent, avec les seuls accès vivants", async () => {
    // Given Lina, membre de Facili-TACCT, rattachée aussi à la main jusqu'à la fin de l'année
    const lina = await prisma.person.create({
      data: {
        username: "lina.martin",
        fullname: "Lina Martin",
        source: "BETA",
        startups: ["facili-tacct"],
        startupAssignments: {
          create: { startupGhid: "facili-tacct", until: new Date("2026-12-31"), createdBy: "op" },
        },
      },
      select: { id: true },
    });

    // And un projet Scalingo rattaché à Facili-TACCT avec deux applications, une équipe
    // GitHub détachée depuis, et le projet d'une autre startup
    const projet = await ressource("scalingo", "projet-tacct", "tacct");
    await ressource("scalingo", "tacct-prod", "tacct-prod, osc-fr1", "projet-tacct");
    await ressource("scalingo", "tacct-preprod", "tacct-preprod, osc-fr1", "projet-tacct");
    const equipe = await ressource("github", "equipe-tacct", "Équipe TACCT");
    const autre = await ressource("scalingo", "projet-ecolab", "ecolab");
    await ressource("scalingo", "ecolab-api", "ecolab-api, osc-fr1", "projet-ecolab");
    await ressource("github", "equipe-libre", "Équipe libre");

    await rattacher(projet, "facili-tacct");
    await rattacher(equipe, "facili-tacct", DEPART);
    await rattacher(autre, "ecolab");

    // And sur l'application de prod, l'accès vivant de Lina, un accès retiré, et celui d'un
    // compte supprimé
    await compte("scalingo", "lina@exemple.fr", lina.id, "EMAIL_EXACT");
    await compte("scalingo", "ancien@exemple.fr", null, "NONE", DEPART);
    await acces("scalingo", "lina@exemple.fr", "tacct-prod", "collaborator");
    await acces("scalingo", "lina@exemple.fr", "tacct-preprod", "owner", DEPART);
    await acces("scalingo", "ancien@exemple.fr", "tacct-prod", "owner");
    await acces("scalingo", "lina@exemple.fr", "ecolab-api", "limited");

    // When on lit les services de Facili-TACCT
    const lus = await lireLesServicesDeLaStartup("facili-tacct");

    // Then seul le rattachement vivant compte, et le projet vient avec ses deux
    // applications, sans rien de la startup voisine ni de l'équipe détachée
    expect(lus.rattachements.map(({ resourceId }) => resourceId)).toEqual([projet]);
    expect(lus.ressources.map(({ label }) => label).sort()).toEqual([
      "tacct",
      "tacct-preprod, osc-fr1",
      "tacct-prod, osc-fr1",
    ]);

    // Then un seul accès reste, celui de Lina, avec ce qu'il faut pour dire si elle est de
    // l'équipe : ses startups collectées et ses rattachements manuels ouverts
    expect(lus.acces).toEqual([
      {
        resourceId: expect.any(String),
        role: "collaborator",
        firstSeenAt: ARRIVEE,
        compte: {
          id: expect.any(String),
          handle: "lina@exemple.fr",
          matchMethod: "EMAIL_EXACT",
          compteDeService: null,
          personne: {
            username: "lina.martin",
            fullname: "Lina Martin",
            startups: ["facili-tacct"],
            rattachementsManuels: [
              { startupGhid: "facili-tacct", until: new Date("2026-12-31"), endedAt: null },
            ],
          },
        },
      },
    ]);
    const [service] = assemblerLesServices({
      ghid: "facili-tacct",
      ...lus,
      aujourdHui: new Date("2026-11-20T10:00:00Z"),
      nommage: NOMMAGE,
    });
    expect(
      service?.acces.flatMap(({ ressources }) => ressources.map(({ libelle }) => libelle)),
    ).toEqual(["tacct-prod, osc-fr1"]);

    // When on lit ce qui reste à rattacher
    const { ressources, rattacheesQuelquePart } = await lireLesRessourcesRattachables();

    // Then toutes les ressources y sont, et seuls les rattachements vivants les retiennent :
    // l'équipe détachée redevient libre
    expect(ressources).toHaveLength(7);
    expect([...rattacheesQuelquePart].sort()).toEqual([projet, autre].sort());
  });
});
