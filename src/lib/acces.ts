import { connecteur } from "@/connectors";
import type { CompteAvecSesAcces, Nommage } from "@/core/acces";
import { FOURNISSEUR_PERIMETRE, NOM_DU_PERIMETRE } from "@/core/collecte";
import { prisma } from "@/lib/db";

export const NOMMAGE: Nommage = {
  systeme: (provider) =>
    provider === FOURNISSEUR_PERIMETRE
      ? NOM_DU_PERIMETRE
      : (connecteur(provider)?.contract.label ?? provider),
  role: (provider, role) => connecteur(provider)?.contract.libelleDuRole?.(role) ?? role,
};

/**
 * Les comptes vivants de chaque personne et leurs accès vivants, par identifiant de personne.
 *
 * Tous les rattachements y sont, ressemblance comprise : un état des lieux dit ce qui est
 * observé, là où le calcul d'un départ (`systemesDeLaPersonne`) ne garde que ce qu'il a le
 * droit de couper.
 */
export async function lireLesAcces(
  personIds: readonly string[],
): Promise<ReadonlyMap<string, CompteAvecSesAcces[]>> {
  const comptes = await prisma.externalIdentity.findMany({
    where: { personId: { in: [...personIds] }, vanishedAt: null },
    select: {
      personId: true,
      provider: true,
      handle: true,
      matchMethod: true,
      grants: {
        where: { vanishedAt: null },
        select: {
          role: true,
          firstSeenAt: true,
          resource: { select: { label: true, url: true } },
        },
      },
    },
  });

  const parPersonne = new Map<string, CompteAvecSesAcces[]>();
  for (const { personId, ...compte } of comptes) {
    if (personId === null) {
      continue;
    }
    parPersonne.set(personId, [...(parPersonne.get(personId) ?? []), compte]);
  }
  return parPersonne;
}
