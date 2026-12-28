import { describe, expect, it } from "vitest";

import type { PlannedStep } from "@/core/connector";
import { type EtapeRemplacee, pointagesReportes } from "@/core/report";

const ANCIEN = "plan-1";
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
    etat: "SUCCEEDED",
    validation: "NONE",
    ...surcharge,
  };
}

const reprises = (ancienne: EtapeRemplacee, nouvelle = planifiee()) => [
  ...pointagesReportes(ANCIEN, [ancienne], [nouvelle]).keys(),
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

    // Given une étape faite, dont le modèle a changé le contenu, l'acteur ou le contrôle
    expect(reprises(remplacee(), planifiee({ params: { lieu: "Angers" } }))).toEqual([]);
    expect(reprises(remplacee(), planifiee({ expectedActor: "SUBJECT" }))).toEqual([]);
    expect(reprises(remplacee(), planifiee({ validationBy: "DELEGATE" }))).toEqual([]);
    expect(reprises(remplacee(), planifiee({ idempotencyKey: `${CLE}-bis` }))).toEqual([]);
  });

  it("ne reprend jamais une étape de connecteur, seule la collecte disant si l'accès est là", () => {
    const { template: _, ...connecteur } = planifiee();

    expect(reprises(remplacee({ deModele: false }), connecteur)).toEqual([]);
    expect(reprises(remplacee({ deModele: false }))).toEqual([]);
    expect(reprises(remplacee(), connecteur)).toEqual([]);
  });
});
