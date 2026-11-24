import type { Prisma } from "@/generated/prisma/client";

/**
 * Depuis combien de temps une collecte peut rester ouverte avant qu'on la tienne
 * pour morte. Un run s'ouvre en échec et n'est promu qu'à la fin : un conteneur
 * redémarré en cours de route laisse donc une trace ouverte pour toujours, et sans
 * cette péremption elle interdirait toute nouvelle collecte.
 */
export const PEREMPTION_MINUTES = 30;

export function seuilDePeremption(maintenant: Date): Date {
  return new Date(maintenant.getTime() - PEREMPTION_MINUTES * 60_000);
}

/**
 * Un relevé ouvert depuis moins que la péremption : sa lecture est en cours, et le statut
 * d'échec qu'il porte depuis son ouverture ne dit encore rien.
 */
export function lectureEnCours(
  releve: { startedAt: Date; finishedAt: Date | null },
  maintenant: Date,
): boolean {
  return releve.finishedAt === null && releve.startedAt >= seuilDePeremption(maintenant);
}

/**
 * Écarte les relevés dont la lecture est en cours. Un écran qui prend « le dernier relevé »
 * d'un système lirait sinon une panne pendant toute la collecte, et le dernier état conclu
 * est le seul qui dise quelque chose.
 *
 * Un relevé resté ouvert au-delà de la péremption est gardé : un redémarrage l'a laissé sans
 * fin, et c'est bien l'échec qu'il affiche.
 */
export function horsLecturesEnCours(maintenant: Date): Prisma.SyncRunWhereInput {
  return {
    OR: [{ finishedAt: { not: null } }, { startedAt: { lt: seuilDePeremption(maintenant) } }],
  };
}
