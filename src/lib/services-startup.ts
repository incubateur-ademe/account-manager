import type { AccesLu, RattachementLu, RessourceLue } from "@/core/services-startup";
import { prisma } from "@/lib/db";

export interface ServicesLus {
  rattachements: RattachementLu[];
  ressources: RessourceLue[];
  acces: AccesLu[];
}

const RESSOURCE = { id: true, provider: true, label: true, url: true, parentId: true } as const;

/**
 * Les rattachements vivants d'une startup, leurs ressources et les contenus de celles-ci,
 * et les accès vivants posés sur l'ensemble par des comptes vivants.
 *
 * Les contenus se lisent ici parce qu'un contenant rattaché les couvre, y compris ceux que
 * la collecte a vus après le rattachement. Le noyau décide ensuite de ce qui est couvert.
 */
export async function lireLesServicesDeLaStartup(ghid: string): Promise<ServicesLus> {
  const rattachements = await prisma.resourceAssignment.findMany({
    where: { startupGhid: ghid, endedAt: null },
    select: { id: true, resourceId: true, createdBy: true, createdAt: true },
  });
  const rattachees = rattachements.map((rattachement) => rattachement.resourceId);

  const ressources =
    rattachees.length === 0
      ? []
      : await prisma.resource.findMany({
          where: { OR: [{ id: { in: rattachees } }, { parentId: { in: rattachees } }] },
          select: RESSOURCE,
        });

  const grants =
    ressources.length === 0
      ? []
      : await prisma.accessGrant.findMany({
          where: {
            resourceId: { in: ressources.map((ressource) => ressource.id) },
            vanishedAt: null,
            externalIdentity: { vanishedAt: null },
          },
          select: {
            resourceId: true,
            role: true,
            firstSeenAt: true,
            externalIdentity: {
              select: {
                id: true,
                handle: true,
                matchMethod: true,
                serviceAccount: { select: { label: true } },
                person: {
                  select: {
                    username: true,
                    fullname: true,
                    startups: true,
                    startupAssignments: {
                      where: { endedAt: null },
                      select: { startupGhid: true, until: true, endedAt: true },
                    },
                  },
                },
              },
            },
          },
        });

  return {
    rattachements,
    ressources,
    acces: grants.map(({ externalIdentity: compte, ...grant }) => ({
      ...grant,
      compte: {
        id: compte.id,
        handle: compte.handle,
        matchMethod: compte.matchMethod,
        compteDeService: compte.serviceAccount?.label ?? null,
        personne:
          compte.person === null
            ? null
            : {
                username: compte.person.username,
                fullname: compte.person.fullname,
                startups: compte.person.startups,
                rattachementsManuels: compte.person.startupAssignments,
              },
      },
    })),
  };
}

/**
 * Ce qu'on peut encore rattacher à une startup : toutes les ressources, et l'ensemble de
 * celles qu'une startup quelconque compte déjà. Quelques centaines de lignes, lues d'un
 * bloc plutôt que filtrées en base, pour que la règle des suggestions reste dans le noyau.
 */
export async function lireLesRessourcesRattachables(): Promise<{
  ressources: RessourceLue[];
  rattacheesQuelquePart: ReadonlySet<string>;
}> {
  const [ressources, vivants] = await Promise.all([
    prisma.resource.findMany({ select: RESSOURCE }),
    prisma.resourceAssignment.findMany({
      where: { endedAt: null },
      select: { resourceId: true },
      distinct: ["resourceId"],
    }),
  ]);

  return {
    ressources,
    rattacheesQuelquePart: new Set(vivants.map((vivant) => vivant.resourceId)),
  };
}
