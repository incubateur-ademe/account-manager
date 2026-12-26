import { describe, expect, it } from "vitest";

import { CONNECTEURS } from "@/connectors";
import { prisma } from "@/lib/db";
import { executerSync } from "@/lib/sync/executer";
import { politiqueJetable } from "@/test/politique-jetable";

import { lireAvancementDeCollecte } from "./avancement-collecte";

/**
 * Ce que l'écran des collectes relit pour suivre la dernière, contre une vraie base.
 *
 * Trois traces du journal se relient par leur clé de corrélation, et les relevés par la date
 * de début qu'ils partagent avec le début : c'est cette jonction que le test tient, le calcul
 * des étapes l'étant plus bas, dans `src/core/avancement-collecte.test.ts`.
 */

politiqueJetable("avancement-collecte");

const VEILLE = new Date("2026-11-19T02:00:00.000Z");
const CLIC = new Date("2026-11-20T15:32:00.000Z");
const DEBUT = new Date("2026-11-20T15:32:00.400Z");

async function tracer(
  action: string,
  at: Date,
  correlationId: string,
  after?: Record<string, string | boolean | string[]>,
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

  it("ne lit que les systèmes choisis, et laisse aux autres leur dernier relevé", async () => {
    // Given une nuit qui a tout lu
    await releve("notion", VEILLE, true);
    await releve("github", VEILLE, true);

    // When une opératrice lance une collecte de GitHub seul, pas encore commencée
    await tracer("sync.lancement", CLIC, "partielle", { systemes: ["github"] });

    // Then le suivi n'annonce que le référentiel des personnes, GitHub et l'étape finale
    expect(await lireAvancementDeCollecte(new Date(CLIC.getTime() + 100))).toMatchObject({
      etat: "en-cours",
      rang: 1,
      total: 3,
      suivant: "Lecture de GitHub",
    });

    // When elle se déroule jusqu'au bout, sans credential pour aucun système
    await executerSync(DEBUT, "partielle", () => undefined, ["github"]);

    // Then elle n'a ouvert de relevé que pour ces deux-là : un « non lu » écrit pour Notion
    // remplacerait à l'écran son état de la nuit
    const releves = await prisma.syncRun.findMany({
      where: { startedAt: DEBUT },
      select: { provider: true },
    });
    expect(releves.map(({ provider }) => provider).sort()).toEqual(["espace-membre", "github"]);

    // Then le bilan se tient sur ces deux-là
    expect(await lireAvancementDeCollecte(new Date())).toMatchObject({
      etat: "terminee",
      nonLus: ["GitHub"],
    });

    // When la suivante part sans choix
    const complete = new Date(DEBUT.getTime() + 600_000);
    await executerSync(complete, "complete", () => undefined);

    // Then tous les systèmes du registre retrouvent un relevé
    expect(await prisma.syncRun.count({ where: { startedAt: complete } })).toBe(
      CONNECTEURS.length + 1,
    );

    // Then son bilan les compte tous, le choix de la précédente ne le restreignant plus
    const tous = CONNECTEURS.map(({ contract }) => contract.label);
    const bilan = await lireAvancementDeCollecte(new Date());
    expect(bilan).toMatchObject({ etat: "terminee", nonLus: tous });

    // When un lancement partiel se perd avant d'avoir commencé
    const perdu = new Date(Date.now() + 60_000);
    await tracer("sync.lancement", perdu, "perdue", { systemes: ["notion"] });

    // Then passé le délai d'attente, l'écran rend le bilan entier de la collecte complète
    expect(await lireAvancementDeCollecte(new Date(perdu.getTime() + 180_000))).toEqual(bilan);
  });
});
