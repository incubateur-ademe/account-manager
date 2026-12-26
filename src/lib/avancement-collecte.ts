import { z } from "zod";

import { connecteursRetenus } from "@/connectors";
import {
  type Avancement,
  avancementDeCollecte,
  type EtapePrevue,
  lancementTenuPourPerdu,
} from "@/core/avancement-collecte";
import { FOURNISSEUR_PERIMETRE, NOM_DU_PERIMETRE } from "@/core/collecte";
import { prisma } from "@/lib/db";
import { PEREMPTION_MINUTES } from "@/lib/sync/releves-ouverts";

const debutSchema = z.object({ debut: z.iso.datetime() });
/** Une trace sans cette liste est celle d'une collecte de tous les systèmes. */
const choixSchema = z.object({ systemes: z.array(z.string()) });
const finSchema = z.object({ echec: z.boolean() });

/** Dans l'ordre où `executerSync` les lit : le référentiel des personnes d'abord. */
function etapesPrevues(trace: unknown): EtapePrevue[] {
  const choix = choixSchema.safeParse(trace);
  return [
    {
      cle: FOURNISSEUR_PERIMETRE,
      nom: NOM_DU_PERIMETRE,
      titre: "Lecture du référentiel des personnes",
    },
    ...connecteursRetenus(choix.success ? choix.data.systemes : null).map(({ contract }) => ({
      cle: contract.key,
      nom: contract.label,
      titre: `Lecture de ${contract.label}`,
    })),
  ];
}

/**
 * Les traces de la dernière collecte : son lancement, son début et sa fin dans le journal,
 * et ses relevés, qui portent tous pour date de début celle que le début annonce.
 */
export async function lireAvancementDeCollecte(maintenant: Date): Promise<Avancement> {
  const [lancement, debut] = await Promise.all([
    prisma.auditEvent.findFirst({
      where: { action: "sync.lancement" },
      orderBy: { at: "desc" },
      select: { targetId: true, at: true, after: true },
    }),
    prisma.auditEvent.findFirst({
      where: { action: "sync.debut" },
      orderBy: { at: "desc" },
      select: { correlationId: true, at: true, after: true },
    }),
  ]);

  // Un lancement que le début n'a pas encore suivi : sa clé de corrélation n'est pas celle
  // du dernier début, et il est plus récent que lui. Un lancement perdu n'en est plus un :
  // sa liste de systèmes restreindrait sinon le bilan de la collecte qui le précède.
  const lancementEnAttente =
    lancement !== null &&
    lancement.targetId !== debut?.correlationId &&
    (debut === null || lancement.at > debut.at) &&
    !lancementTenuPourPerdu(lancement.at, maintenant)
      ? lancement.at
      : null;

  const lu = debut === null ? null : debutSchema.safeParse(debut.after);
  const dateDeDebut = lu?.success ? new Date(lu.data.debut) : null;

  const [releves, fin] =
    debut?.correlationId && dateDeDebut
      ? await Promise.all([
          prisma.syncRun.findMany({
            where: { capability: "list", startedAt: dateDeDebut },
            select: { provider: true, finishedAt: true, status: true },
          }),
          prisma.auditEvent.findFirst({
            where: { action: "sync.fin", correlationId: debut.correlationId },
            select: { at: true, after: true },
          }),
        ])
      : [[], null];

  const finLue = fin === null ? null : finSchema.safeParse(fin.after);

  return avancementDeCollecte({
    etapes: etapesPrevues(lancementEnAttente === null ? debut?.after : lancement?.after),
    lancementEnAttente,
    debut: dateDeDebut,
    releves: releves.map(({ provider, finishedAt, status }) => ({
      provider,
      termine: finishedAt !== null,
      statut: status,
    })),
    fin: fin !== null && finLue?.success ? { le: fin.at, echec: finLue.data.echec } : null,
    maintenant,
    peremptionMinutes: PEREMPTION_MINUTES,
  });
}
