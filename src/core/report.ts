import type { PlannedStep } from "@/core/connector";
import { type EtapeSuivie, estSoldee } from "@/core/dossier";
import { ACTEUR_PAR_DEFAUT, parametresCanoniques } from "@/core/plan";

/** Une étape d'un plan remplacé, telle que la base la rend. */
export interface EtapeRemplacee extends EtapeSuivie {
  idempotencyKey: string;
  params: Record<string, unknown>;
  /** Vrai pour une étape déclarée par un modèle, faux pour une étape de connecteur. */
  deModele: boolean;
  expectedActor: string;
  validationBy: string | null;
}

/**
 * Les étapes soldées d'un plan remplacé que le nouveau plan reprend telles quelles, par
 * clé d'idempotence sans suffixe de plan.
 *
 * Seules les étapes de modèle se reportent. Celles d'un connecteur repartent de la
 * dernière collecte, seule à dire si l'accès est encore là.
 */
export function pointagesReportes<Ancienne extends EtapeRemplacee>(
  ancienPlanId: string,
  anciennes: readonly Ancienne[],
  nouvelles: readonly PlannedStep[],
): Map<string, Ancienne> {
  const suffixe = `:${ancienPlanId}`;
  const parCle = new Map(
    anciennes
      .filter((etape) => etape.deModele && estSoldee(etape))
      .map((etape) => [
        etape.idempotencyKey.endsWith(suffixe)
          ? etape.idempotencyKey.slice(0, -suffixe.length)
          : etape.idempotencyKey,
        etape,
      ]),
  );

  const reportes = new Map<string, Ancienne>();
  for (const nouvelle of nouvelles) {
    const ancienne = parCle.get(nouvelle.idempotencyKey);
    if (ancienne && nouvelle.template && memeContenu(ancienne, nouvelle)) {
      reportes.set(nouvelle.idempotencyKey, ancienne);
    }
  }
  return reportes;
}

function memeContenu(ancienne: EtapeRemplacee, nouvelle: PlannedStep): boolean {
  return (
    ancienne.expectedActor === (nouvelle.expectedActor ?? ACTEUR_PAR_DEFAUT) &&
    ancienne.validationBy === (nouvelle.validationBy ?? null) &&
    parametresCanoniques(ancienne.params) === parametresCanoniques(nouvelle.params)
  );
}
