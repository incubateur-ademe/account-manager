import type { SyncStatus } from "@/generated/prisma/enums";

/** Un système que la collecte lit, dans l'ordre où elle le lit. */
export interface EtapePrevue {
  cle: string;
  /** Le nom du système, pour dire ce qui a échoué. */
  nom: string;
  /** Ce que fait l'étape, pour dire où en est la collecte. */
  titre: string;
}

/** Le relevé d'un système pour la collecte suivie. */
export interface ReleveLu {
  provider: string;
  termine: boolean;
  statut: SyncStatus;
}

export type Avancement =
  | { etat: "aucune" }
  | {
      etat: "en-cours";
      depuis: Date;
      rang: number;
      total: number;
      titre: string;
      suivant: string | null;
    }
  | {
      etat: "terminee";
      le: Date;
      echec: boolean;
      lus: number;
      partiels: string[];
      enEchec: string[];
      nonLus: string[];
    }
  | { etat: "interrompue"; depuis: Date };

/**
 * Le temps qu'un lancement laisse au début pour s'écrire. Au-delà, le lancement est tenu
 * pour perdu, et l'écran revient à la dernière collecte qui a commencé.
 */
const ATTENTE_DU_DEBUT_MS = 2 * 60_000;

export function lancementTenuPourPerdu(lancement: Date, maintenant: Date): boolean {
  return maintenant.getTime() - lancement.getTime() > ATTENTE_DU_DEBUT_MS;
}

/** L'étape qui suit la lecture du dernier système, et qu'aucun relevé ne trace. */
export const ETAPE_FINALE = "Rapprochement et constats";

/**
 * Où en est la dernière collecte, à partir de ce que la base en garde.
 *
 * Une collecte se suit par trois traces : son lancement à la main quand il y en a un, son
 * début et sa fin, que le journal porte sous la même clé de corrélation. Entre les deux,
 * chaque système écrit son relevé, et ce relevé n'est clos qu'une fois le système lu. Le
 * rapprochement et les constats viennent après le dernier relevé et n'en écrivent aucun :
 * seule la fin dit qu'ils sont faits.
 *
 * Un lancement que le début n'a pas encore suivi compte déjà comme une collecte en cours,
 * faute de quoi l'écran rendu juste après le clic dirait la collecte précédente terminée.
 *
 * Au-delà de la péremption, une collecte sans fin est tenue pour interrompue : un
 * conteneur redémarré en cours de route ne l'aurait jamais close.
 */
export function avancementDeCollecte(entree: {
  etapes: readonly EtapePrevue[];
  lancementEnAttente: Date | null;
  debut: Date | null;
  releves: readonly ReleveLu[];
  fin: { le: Date; echec: boolean } | null;
  maintenant: Date;
  peremptionMinutes: number;
}): Avancement {
  const { etapes, lancementEnAttente, debut, releves, fin, maintenant, peremptionMinutes } = entree;
  const total = etapes.length + 1;
  const perime = (depuis: Date) =>
    maintenant.getTime() - depuis.getTime() > peremptionMinutes * 60_000;

  if (lancementEnAttente !== null && !lancementTenuPourPerdu(lancementEnAttente, maintenant)) {
    return {
      etat: "en-cours",
      depuis: lancementEnAttente,
      rang: 1,
      total,
      titre: etapes[0]?.titre ?? ETAPE_FINALE,
      suivant: etapes[1]?.titre ?? (etapes.length > 0 ? ETAPE_FINALE : null),
    };
  }

  if (debut === null) {
    return { etat: "aucune" };
  }

  const parSysteme = new Map(releves.map((releve) => [releve.provider, releve]));
  const nommer = (cles: readonly string[]) =>
    etapes.filter(({ cle }) => cles.includes(cle)).map(({ nom }) => nom);
  const avecStatut = (statut: SyncStatus) =>
    nommer(releves.filter((releve) => releve.statut === statut).map(({ provider }) => provider));

  if (fin !== null) {
    return {
      etat: "terminee",
      le: fin.le,
      echec: fin.echec,
      lus: releves.filter(({ statut }) => statut === "OK" || statut === "PARTIAL").length,
      partiels: avecStatut("PARTIAL"),
      enEchec: avecStatut("FAILED"),
      nonLus: avecStatut("SKIPPED"),
    };
  }

  if (perime(debut)) {
    return { etat: "interrompue", depuis: debut };
  }

  const enCours = etapes.findIndex(({ cle }) => parSysteme.get(cle)?.termine !== true);
  const rang = enCours === -1 ? total : enCours + 1;
  const libelles = [...etapes.map(({ titre }) => titre), ETAPE_FINALE];

  return {
    etat: "en-cours",
    depuis: debut,
    rang,
    total,
    titre: libelles[rang - 1] ?? ETAPE_FINALE,
    suivant: libelles[rang] ?? null,
  };
}

export interface ReleveDate {
  id: string;
  startedAt: Date;
  finishedAt: Date | null;
}

/**
 * La durée de chaque relevé, en millisecondes, ou `null` pour un relevé encore ouvert.
 *
 * Les relevés d'une collecte portent tous sa date de début, et se lisent l'un après l'autre :
 * un relevé commence quand le précédent de la même collecte finit, et le premier au début de
 * la collecte. Le temps passé entre deux lectures, sur les startups ou les sondes, est donc
 * compté au relevé qui suit.
 *
 * Un relevé dont le précédent n'est pas dans la liste, coupée par la pagination, est compté
 * depuis le début de la collecte, ce qui le surestime.
 */
export function dureesDesReleves(releves: readonly ReleveDate[]): Map<string, number | null> {
  const parCollecte = new Map<number, ReleveDate[]>();
  for (const releve of releves) {
    const cle = releve.startedAt.getTime();
    parCollecte.set(cle, [...(parCollecte.get(cle) ?? []), releve]);
  }

  const durees = new Map<string, number | null>();
  for (const [debut, groupe] of parCollecte) {
    const clos = groupe
      .filter((releve): releve is ReleveDate & { finishedAt: Date } => releve.finishedAt !== null)
      .sort((a, b) => a.finishedAt.getTime() - b.finishedAt.getTime());
    let depuis = debut;
    for (const releve of clos) {
      durees.set(releve.id, Math.max(0, releve.finishedAt.getTime() - depuis));
      depuis = releve.finishedAt.getTime();
    }
    for (const releve of groupe) {
      if (releve.finishedAt === null) {
        durees.set(releve.id, null);
      }
    }
  }
  return durees;
}
