import type { Intent, PlannedStep, RiskLevel, SubjectRef } from "@/core/connector";

type Personne = Extract<SubjectRef, { kind: "person" }>;

export interface RetraitManuel {
  systemKey: string;
  action: string;
  /** D'où la personne sort, tel que le libellé le dit : « de l'organisation Grafana ». */
  lieu: string;
  /** La liste où son absence se constate : « la liste des membres de l'équipe ». */
  liste: string;
  runbook: string;
  riskLevel: RiskLevel;
  deeplink?: string;
}

/**
 * L'étape qu'un départ demande sur un système que cet outil lit sans y écrire, décidée
 * sans rien lire, et toujours à la main. Elle sort même quand aucun compte n'est relevé :
 * sans credential la collecte ne lit rien, et un compte ouvert sous une adresse personnelle
 * ne se rattache pas seul.
 */
export function planifierRetraitManuel(
  intent: Intent,
  retrait: RetraitManuel,
): readonly PlannedStep[] {
  if (intent.kind !== "revoke" || intent.subject.kind !== "person") {
    return [];
  }
  const sujet: Personne = intent.subject;
  const { username } = sujet;
  const comptes = [
    ...new Map(
      (sujet.acces ?? []).map(({ identityExternalId, identityHandle }) => [
        identityExternalId,
        identityHandle ?? identityExternalId,
      ]),
    ).values(),
  ];

  return [
    {
      systemKey: retrait.systemKey,
      capability: "revoke",
      tier: "manual",
      action: retrait.action,
      label: `Retirer ${username}${comptes.length > 0 ? ` (${comptes.length > 1 ? "comptes" : "compte"} ${comptes.join(", ")})` : ""} ${retrait.lieu}`,
      // Les comptes relevés restent au libellé, hors de l'empreinte : un changement d'adresse
      // vu par la collecte suivante ferait sinon refuser tout le plan confirmé.
      params: { username },
      riskLevel: retrait.riskLevel,
      expectedState: { membre: false },
      idempotencyKey: `${retrait.systemKey}:revoke:${username}`,
      manual: {
        title: `Retirer ${username} ${retrait.lieu}`,
        runbook: retrait.runbook,
        ...(retrait.deeplink === undefined ? {} : { deeplink: retrait.deeplink }),
        doneWhen:
          comptes.length === 0
            ? `Aucun compte au nom de ${username} n'apparaît plus dans ${retrait.liste}. Le compte peut y porter une adresse personnelle plutôt que son adresse beta.gouv.`
            : `${comptes.join(", ")} ${comptes.length > 1 ? "n'apparaissent" : "n'apparaît"} plus dans ${retrait.liste}.`,
      },
    },
  ];
}
