import { CONNECTEURS } from "@/connectors";
import { type BlocageInstalle, blocagesInstalles, FOURNISSEUR_PERIMETRE } from "@/core/collecte";
import { prisma } from "@/lib/db";

/** Assez pour que la table des exécutions couvre plusieurs jours de tous les systèmes. */
export const PASSAGES_AFFICHES = 60;

/**
 * Un blocage installé se lit dans la série des passages d'un même système. La fenêtre se
 * compte donc par système : commune à tous, des collectes partielles répétées la
 * rempliraient et feraient disparaître le blocage d'un système qu'elles ne lisent pas.
 */
const PASSAGES_PAR_SYSTEME = 10;

/**
 * Les garde-fous dont le blocage tient, tels que l'écran des collectes les annonce en
 * tête.
 *
 * L'écran les montre et l'action qui les lève les recalcule, par cet appel-ci des deux
 * côtés. C'est ce qui donne son sens au refus de l'action : deux lectures qui se
 * ressembleraient sans être la même laisseraient passer une décision posée sur des
 * nombres qu'aucun écran n'a annoncés, ce que cette garde existe précisément pour
 * empêcher.
 */
export async function blocagesDuMoment(): Promise<BlocageInstalle[]> {
  const systemes = [FOURNISSEUR_PERIMETRE, ...CONNECTEURS.map(({ contract }) => contract.key)];
  const runs = await Promise.all(
    systemes.map((provider) =>
      prisma.syncRun.findMany({
        where: { provider },
        orderBy: { startedAt: "desc" },
        take: PASSAGES_PAR_SYSTEME,
        select: { provider: true, error: true },
      }),
    ),
  );

  return blocagesInstalles(runs.flat());
}
