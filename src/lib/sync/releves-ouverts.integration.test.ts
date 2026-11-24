import { describe, expect, it } from "vitest";

import type { SyncStatus } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { horsLecturesEnCours, lectureEnCours } from "@/lib/sync/releves-ouverts";

/**
 * Le dernier relevé d'un système, tel que les écrans le cherchent, contre une vraie base.
 *
 * Un relevé s'ouvre en échec et n'est promu qu'à la fin. Pris pour le dernier relevé pendant
 * la collecte, il ferait afficher une panne sur chaque système jusqu'à ce qu'il se referme.
 */

const MAINTENANT = new Date("2026-11-25T10:00:00Z");
const HIER = new Date("2026-11-24T02:00:00Z");
const IL_Y_A_DIX_MINUTES = new Date("2026-11-25T09:50:00Z");
const IL_Y_A_UNE_HEURE = new Date("2026-11-25T09:00:00Z");

const releve = (
  provider: string,
  startedAt: Date,
  status: SyncStatus,
  finishedAt: Date | null = new Date(startedAt.getTime() + 60_000),
) =>
  prisma.syncRun.create({ data: { provider, capability: "list", status, startedAt, finishedAt } });

/** La requête des écrans : le dernier relevé de chaque système. */
const derniersReleves = () =>
  prisma.syncRun.findMany({
    where: { capability: "list", ...horsLecturesEnCours(MAINTENANT) },
    distinct: ["provider"],
    orderBy: { startedAt: "desc" },
    select: { provider: true, status: true, startedAt: true },
  });

describe("le dernier relevé d'un système ignore une lecture en cours", () => {
  it("garde le dernier état conclu pendant la lecture, et tient pour un échec une lecture restée ouverte", async () => {
    // Given un système lu hier, dont la lecture a repris il y a dix minutes et court encore
    await releve("scaleway", HIER, "OK");
    const enCours = await releve("scaleway", IL_Y_A_DIX_MINUTES, "FAILED", null);

    // Given un système lu hier, dont la lecture ouverte il y a une heure ne s'est jamais fermée
    await releve("scalingo", HIER, "OK");
    const abandonnee = await releve("scalingo", IL_Y_A_UNE_HEURE, "FAILED", null);

    // Given un système dont la dernière lecture a échoué pour de bon
    await releve("notion", HIER, "OK");
    await releve("notion", IL_Y_A_UNE_HEURE, "FAILED");

    // When les écrans cherchent le dernier relevé de chaque système
    const derniers = await derniersReleves();

    // Then la lecture en cours laisse voir l'état conclu d'hier, l'abandonnée et la vraie
    // panne restent des échecs
    expect(
      derniers
        .map(({ provider, status, startedAt }) => [provider, status, startedAt])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ).toEqual([
      ["notion", "FAILED", IL_Y_A_UNE_HEURE],
      ["scaleway", "OK", HIER],
      ["scalingo", "FAILED", IL_Y_A_UNE_HEURE],
    ]);

    // Then la liste des relevés dit « en cours » pour la seule lecture qui court encore
    expect(lectureEnCours(enCours, MAINTENANT)).toBe(true);
    expect(lectureEnCours(abandonnee, MAINTENANT)).toBe(false);
  });
});
