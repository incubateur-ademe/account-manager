import { describe, expect, it } from "vitest";

import { prisma } from "@/lib/db";

import { lireAvancementDeCollecte } from "./avancement-collecte";

/**
 * Ce que l'écran des collectes relit pour suivre la dernière, contre une vraie base.
 *
 * Trois traces du journal se relient par leur clé de corrélation, et les relevés par la date
 * de début qu'ils partagent avec le début : c'est cette jonction que le test tient, le calcul
 * des étapes l'étant plus bas, dans `src/core/avancement-collecte.test.ts`.
 */

const VEILLE = new Date("2026-11-19T02:00:00.000Z");
const CLIC = new Date("2026-11-20T15:32:00.000Z");
const DEBUT = new Date("2026-11-20T15:32:00.400Z");

async function tracer(
  action: string,
  at: Date,
  correlationId: string,
  after?: Record<string, string | boolean>,
): Promise<void> {
  await prisma.auditEvent.create({
    data: {
      at,
      actorKind: action === "sync.lancement" ? "HUMAN" : "SYSTEM",
      action,
      targetType: "collecte",
      targetId: correlationId,
      correlationId,
      ...(after ? { after } : {}),
      result: "SUCCESS",
    },
  });
}

async function releve(provider: string, debut: Date, termine: boolean): Promise<void> {
  await prisma.syncRun.create({
    data: {
      provider,
      capability: "list",
      startedAt: debut,
      finishedAt: termine ? debut : null,
      status: termine ? "OK" : "FAILED",
    },
  });
}

describe("l'avancement de la dernière collecte, relu en base", () => {
  it("relie le lancement, le début, les relevés et la fin de la même collecte, sans mêler la précédente", async () => {
    // Given la collecte de la nuit, commencée, lue et finie
    await tracer("sync.debut", VEILLE, "nuit", { debut: VEILLE.toISOString() });
    await releve("espace-membre", VEILLE, true);
    await releve("github", VEILLE, true);
    await tracer("sync.fin", new Date(VEILLE.getTime() + 120_000), "nuit", { echec: false });

    // When une opératrice en lance une autre, dont le début n'est pas encore écrit
    await tracer("sync.lancement", CLIC, "manuelle");

    // Then la collecte est en cours sur sa première étape, et non la nuit terminée
    expect(await lireAvancementDeCollecte(new Date(CLIC.getTime() + 1_000))).toMatchObject({
      etat: "en-cours",
      depuis: CLIC,
      rang: 1,
    });

    // When le début s'écrit, que le référentiel est lu et que GitHub a ouvert son relevé
    await tracer("sync.debut", new Date(DEBUT.getTime() + 50), "manuelle", {
      debut: DEBUT.toISOString(),
    });
    await releve("espace-membre", DEBUT, true);
    await releve("github", DEBUT, false);

    // Then l'étape en cours est GitHub : seuls les relevés de cette collecte comptent, ceux
    // de la nuit, tous clos, n'avancent rien
    expect(await lireAvancementDeCollecte(new Date(DEBUT.getTime() + 20_000))).toMatchObject({
      etat: "en-cours",
      depuis: DEBUT,
      rang: 2,
      titre: "Lecture de GitHub",
    });

    // When sa fin s'écrit
    const fin = new Date(DEBUT.getTime() + 190_000);
    await prisma.syncRun.updateMany({
      where: { provider: "github", startedAt: DEBUT },
      data: { finishedAt: DEBUT, status: "OK" },
    });
    await tracer("sync.fin", fin, "manuelle", { echec: false });

    // Then elle est terminée à l'heure de sa fin, et la fin de la nuit n'y est pour rien
    expect(await lireAvancementDeCollecte(new Date(fin.getTime() + 5_000))).toMatchObject({
      etat: "terminee",
      le: fin,
      echec: false,
      lus: 2,
    });
  });
});
