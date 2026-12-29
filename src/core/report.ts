import type { PlannedStep } from "@/core/connector";
import { type EtapeSuivie, estSoldee, etatQuiSolde } from "@/core/dossier";
import { ACTEUR_PAR_DEFAUT, parametresCanoniques } from "@/core/plan";

/** Une étape d'un plan remplacé, telle que la base la rend. */
export interface EtapeRemplacee extends EtapeSuivie {
  idempotencyKey: string;
  params: Record<string, unknown>;
  /** Vrai pour une étape déclarée par un modèle, faux pour une étape de connecteur. */
  deModele: boolean;
  expectedActor: string;
  validationBy: string | null;
  capability: string;
  /** Posée sur ce qu'aucune collecte ne verra jamais, comme l'émission d'un jeton. */
  engagementKey: string | null;
  /** Faux quand le connecteur a dit qu'un second appel ne devait pas partir. */
  retryable: boolean | null;
  grantExpiresAt: Date | null;
}

/**
 * Les étapes d'un plan remplacé que le nouveau plan reprend telles quelles, par clé
 * d'idempotence sans suffixe de plan.
 *
 * Une étape de connecteur repart de la dernière collecte, seule à dire si l'accès est
 * encore là. L'octroi porteur d'une clé d'engagement fait exception : aucune collecte ne
 * le montre, et le remettre à faire émettrait un second jeton que rien ne révoque.
 */
export function pointagesReportes<Ancienne extends EtapeRemplacee>(
  ancienPlanId: string,
  anciennes: readonly Ancienne[],
  nouvelles: readonly PlannedStep[],
  maintenant: Date,
): Map<string, Ancienne> {
  const suffixe = `:${ancienPlanId}`;
  const parCle = new Map(
    anciennes
      .filter((etape) => (etape.deModele ? estSoldee(etape) : octroiARetenir(etape, maintenant)))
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
    if (ancienne && memeOrigine(ancienne, nouvelle) && memeContenu(ancienne, nouvelle)) {
      reportes.set(nouvelle.idempotencyKey, ancienne);
    }
  }
  return reportes;
}

/**
 * Un octroi que l'exécution du plan remplacé n'aurait pas représenté. Le contrôle n'y
 * entre pas : un jeton refusé au contrôle a quand même été émis.
 */
function octroiARetenir(etape: EtapeRemplacee, maintenant: Date): boolean {
  if (etape.engagementKey === null || etape.capability !== "grant") {
    return false;
  }
  if (etape.grantExpiresAt !== null && etape.grantExpiresAt.getTime() <= maintenant.getTime()) {
    return false;
  }
  return etatQuiSolde(etape.etat) || (etape.etat === "FAILED" && etape.retryable === false);
}

function memeOrigine(ancienne: EtapeRemplacee, nouvelle: PlannedStep): boolean {
  return ancienne.deModele
    ? nouvelle.template !== undefined
    : ancienne.engagementKey === nouvelle.engagementKey;
}

function memeContenu(ancienne: EtapeRemplacee, nouvelle: PlannedStep): boolean {
  return (
    ancienne.capability === nouvelle.capability &&
    ancienne.expectedActor === (nouvelle.expectedActor ?? ACTEUR_PAR_DEFAUT) &&
    ancienne.validationBy === (nouvelle.validationBy ?? null) &&
    parametresCanoniques(ancienne.params) === parametresCanoniques(nouvelle.params)
  );
}
