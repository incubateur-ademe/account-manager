import type { CapaciteDEtape } from "@/core/connector";
import type { SensDossier } from "@/core/dossier";
import type { StepDirection, TemplateKind } from "@/generated/prisma/enums";

/** Ce qu'une étape déclarée fait de l'accès, dans les termes d'une étape de plan. */
export const CAPACITE_DU_SENS: Record<StepDirection, CapaciteDEtape> = {
  ENTRY: "grant",
  EXIT: "revoke",
  NEUTRAL: "neutral",
};

/**
 * Le sens d'une étape de plan se lit sur elle, jamais sur le dossier : un même plan peut
 * ouvrir un accès et en retirer un autre. `null` quand elle ne fait ni l'un ni l'autre, et
 * aucun constat « déjà » n'y a alors de sens.
 *
 * Un geste sur un objet possédé n'est pas une coupure, mais l'objet peut avoir disparu
 * avant qu'on s'en occupe : il se constate comme une sortie.
 */
export function sensDUneEtape(capability: string): SensDossier | null {
  switch (capability) {
    case "grant":
      return "ONBOARDING";
    case "revoke":
    case "reference":
      return "OFFBOARDING";
    default:
      return null;
  }
}

export const SENS_DU_MODELE: Record<TemplateKind, StepDirection> = {
  ONBOARDING: "ENTRY",
  OFFBOARDING: "EXIT",
  CUSTOM: "NEUTRAL",
};
