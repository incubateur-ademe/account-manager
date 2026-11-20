"use server";

import { randomUUID } from "node:crypto";

import { Prisma } from "@/generated/prisma/client";
import { actionTracee } from "@/lib/actions";
import { prisma } from "@/lib/db";
import { requireOperateur } from "@/lib/session";

export type EtatRattachement = { erreur: string } | null;

function chemins(ghid: string): string[] {
  return [`/startups/${ghid}/services`, `/startups/${ghid}`];
}

/**
 * Une ressource ou plusieurs : le bouton d'une suggestion en poste une, celui qui les prend
 * toutes en poste chacune. Une trace par ressource et non une pour le lot, liées par le
 * même `correlationId`, pour qu'un rattachement se relise seul dans le journal.
 */
export async function rattacherDesRessources(
  _etat: EtatRattachement,
  formData: FormData,
): Promise<EtatRattachement> {
  await requireOperateur();

  const ghid = String(formData.get("ghid") ?? "").trim();
  // Dédoublonné dès la lecture : un formulaire se poste sans passer par l'écran qui l'a
  // rendu, et deux fois la même ressource ferait deux traces pour un seul rattachement.
  const ids = [
    ...new Set(
      formData
        .getAll("resourceId")
        .map((valeur) => String(valeur).trim())
        .filter((valeur) => valeur.length > 0),
    ),
  ];

  if (!ghid) {
    return { erreur: "Aucune startup n'a été choisie. Rechargez la page." };
  }
  if (ids.length === 0) {
    return { erreur: "Aucune ressource n'a été choisie. Choisissez-en une, puis rattachez-la." };
  }

  const startup = await prisma.startup.findUnique({ where: { ghid }, select: { ghid: true } });
  if (!startup) {
    return { erreur: "Cette startup n'est pas dans la liste. Rechargez la page." };
  }

  const ressources = await prisma.resource.findMany({
    where: { id: { in: ids } },
    select: { id: true, provider: true, label: true },
  });
  if (ressources.length !== ids.length) {
    return { erreur: "Une ressource choisie n'est plus dans la liste. Rechargez la page." };
  }

  const dejaVivants = new Set(
    (
      await prisma.resourceAssignment.findMany({
        where: { startupGhid: ghid, endedAt: null, resourceId: { in: ids } },
        select: { resourceId: true },
      })
    ).map((vivant) => vivant.resourceId),
  );

  const lot = ressources.length > 1 ? randomUUID() : undefined;

  for (const ressource of ressources) {
    if (dejaVivants.has(ressource.id)) {
      continue;
    }

    try {
      await actionTracee({
        action: "ressource.rattachement",
        targetType: "ressource",
        targetId: ressource.id,
        ...(lot === undefined ? {} : { correlationId: lot }),
        after: { startup: ghid, systeme: ressource.provider, libelle: ressource.label },
        revalider: chemins(ghid),
        ecrire: async (operateur) => {
          await prisma.resourceAssignment.create({
            data: { resourceId: ressource.id, startupGhid: ghid, createdBy: operateur.username },
          });
        },
      });
    } catch (error: unknown) {
      // Deux envois du même formulaire se croisent sur l'index qui n'admet qu'un
      // rattachement vivant par couple : le second arrive sur un fait déjà acquis.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        continue;
      }
      throw error;
    }
  }

  return null;
}

export async function detacherRessource(
  _etat: EtatRattachement,
  formData: FormData,
): Promise<EtatRattachement> {
  await requireOperateur();

  const id = String(formData.get("rattachementId") ?? "").trim();
  if (!id) {
    return { erreur: "Aucune ressource n'a été choisie. Rechargez la page." };
  }

  const rattachement = await prisma.resourceAssignment.findUnique({
    where: { id },
    select: {
      id: true,
      startupGhid: true,
      endedAt: true,
      resource: { select: { id: true, provider: true, label: true } },
    },
  });
  if (!rattachement || rattachement.endedAt !== null) {
    return { erreur: "Cette ressource n'est plus rattachée. Rechargez la page." };
  }

  await actionTracee({
    action: "ressource.detachement",
    targetType: "ressource",
    targetId: rattachement.resource.id,
    before: { startup: rattachement.startupGhid },
    after: {
      systeme: rattachement.resource.provider,
      libelle: rattachement.resource.label,
    },
    revalider: chemins(rattachement.startupGhid),
    ecrire: async (operateur) => {
      await prisma.resourceAssignment.update({
        where: { id: rattachement.id },
        data: { endedAt: new Date(), endedBy: operateur.username },
      });
    },
  });

  return null;
}
