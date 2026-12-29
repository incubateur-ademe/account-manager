import { describe, expect, it } from "vitest";

import type { PlannedStep } from "@/core/connector";
import { type EtapeRemplacee, pointagesReportes } from "@/core/report";

const ANCIEN = "plan-1";
const MAINTENANT = new Date("2026-09-17T09:00:00Z");
const CLE = "modele:incubateur:restituer-le-materiel";

function planifiee(surcharge: Partial<PlannedStep> = {}): PlannedStep {
  return {
    systemKey: "modele",
    capability: "revoke",
    tier: "manual",
    action: "restituer-le-materiel",
    label: "Restituer le matériel",
    params: { lieu: "Paris", objets: ["badge", "poste"] },
    riskLevel: "low",
    expectedState: null,
    idempotencyKey: CLE,
    template: { titre: "Restituer le matériel" },
    ...surcharge,
  } as unknown as PlannedStep;
}

function remplacee(surcharge: Partial<EtapeRemplacee> = {}): EtapeRemplacee {
  return {
    idempotencyKey: `${CLE}:${ANCIEN}`,
    // Les clés reviennent de la base dans un ordre que rien ne garantit.
    params: { objets: ["badge", "poste"], lieu: "Paris" },
    deModele: true,
    expectedActor: "OPERATOR",
    validationBy: null,
    capability: "revoke",
    engagementKey: null,
    retryable: null,
    grantExpiresAt: null,
    etat: "SUCCEEDED",
    validation: "NONE",
    ...surcharge,
  };
}

const reprises = (ancienne: EtapeRemplacee, nouvelle = planifiee()) => [
  ...pointagesReportes(ANCIEN, [ancienne], [nouvelle], MAINTENANT).keys(),
];

describe("ce qu'un plan repris garde de celui qu'il remplace", () => {
  it("reprend une étape de modèle soldée et inchangée, qu'elle soit faite, écartée ou contrôlée", () => {
    expect(reprises(remplacee())).toEqual([CLE]);
    expect(reprises(remplacee({ etat: "SKIPPED" }))).toEqual([CLE]);
    expect(
      reprises(
        remplacee({ validation: "ACCEPTED", validationBy: "OPERATOR", expectedActor: "SUBJECT" }),
        planifiee({ validationBy: "OPERATOR", expectedActor: "SUBJECT" }),
      ),
    ).toEqual([CLE]);
  });

  it("remet à faire ce qui n'était pas soldé, et ce qu'on demande désormais autrement", () => {
    // Given une étape que personne n'a menée au bout
    for (const surcharge of [
      { etat: "PENDING" },
      { etat: "FAILED" },
      { validation: "AWAITING" },
      { validation: "REFUSED" },
    ] as const) {
      expect(reprises(remplacee(surcharge))).toEqual([]);
    }

    // Given une étape faite, dont le modèle a changé le contenu, l'acteur, le contrôle ou le sens
    expect(reprises(remplacee(), planifiee({ params: { lieu: "Angers" } }))).toEqual([]);
    expect(reprises(remplacee(), planifiee({ expectedActor: "SUBJECT" }))).toEqual([]);
    expect(reprises(remplacee(), planifiee({ validationBy: "DELEGATE" }))).toEqual([]);
    expect(reprises(remplacee(), planifiee({ capability: "grant" }))).toEqual([]);
    expect(reprises(remplacee(), planifiee({ capability: "neutral" }))).toEqual([]);
    expect(reprises(remplacee(), planifiee({ idempotencyKey: `${CLE}-bis` }))).toEqual([]);
  });

  it("laisse à la collecte une étape de connecteur, seule à dire si l'accès est là", () => {
    const { template: _, ...connecteur } = planifiee();

    expect(reprises(remplacee({ deModele: false }), connecteur)).toEqual([]);
    expect(reprises(remplacee({ deModele: false }))).toEqual([]);
    expect(reprises(remplacee(), connecteur)).toEqual([]);
  });

  it("garde l'émission qu'aucune collecte ne montre, pour ne pas émettre un second jeton", () => {
    const { template: _, ...connecteur } = planifiee({
      capability: "grant",
      engagementKey: "scalingo:jeton:1",
    });
    const emission = (surcharge: Partial<EtapeRemplacee> = {}) =>
      remplacee({
        deModele: false,
        capability: "grant",
        engagementKey: "scalingo:jeton:1",
        grantExpiresAt: new Date("2026-10-17T09:00:00Z"),
        ...surcharge,
      });

    // Then ce que l'exécution n'aurait pas représenté reste tel quel. Un contrôle refusé n'y
    // change rien, le jeton étant émis.
    for (const surcharge of [
      {},
      { etat: "SKIPPED" },
      { etat: "FAILED", retryable: false },
      { validation: "AWAITING" },
      { validation: "REFUSED" },
      { grantExpiresAt: null },
    ] as const) {
      expect(reprises(emission(surcharge), connecteur)).toEqual([CLE]);
    }

    // Then ce qui n'a pas été émis, ce qui a expiré et ce qui se demande autrement repart.
    for (const surcharge of [
      { etat: "PENDING" },
      { etat: "STALE" },
      { etat: "FAILED", retryable: true },
      { etat: "FAILED", retryable: null },
      { grantExpiresAt: MAINTENANT },
      { capability: "revoke" },
      { engagementKey: null },
      { engagementKey: "scalingo:jeton:2" },
      { params: { lieu: "Angers" } },
    ] as const) {
      expect(reprises(emission(surcharge), connecteur)).toEqual([]);
    }

    // Then un octroi que la collecte montre repart d'elle, même déjà fait.
    const { engagementKey: __, ...ordinaire } = connecteur;
    expect(reprises(emission({ engagementKey: null }), ordinaire)).toEqual([]);
  });
});
