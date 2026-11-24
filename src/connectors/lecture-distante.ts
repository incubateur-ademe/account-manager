import { z } from "zod";

/** Large pour une seule réponse, court devant une nuit de collecte bloquée. */
const DELAI_MS = 15_000;

/** L'attente avant de retenter une lecture qui a échoué pour une cause passagère. */
export const ESPACEMENT_MS = 2_000;

export type Pause = (ms: number) => Promise<void>;

/** Une lecture qui n'a pas abouti, et le statut qui dit si elle peut aboutir plus tard. */
export class ErreurDeLecture extends Error {
  readonly statut: number;

  constructor(texte: string, statut: number) {
    super(texte);
    this.name = "ErreurDeLecture";
    this.statut = statut;
  }
}

const attendre: Pause = (ms) => new Promise((resoudre) => setTimeout(resoudre, ms));

export function messageDe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function passagere(cause: unknown): boolean {
  if (cause instanceof ErreurDeLecture) {
    return cause.statut === 408 || cause.statut === 429 || cause.statut >= 500;
  }
  return cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError");
}

/**
 * Une lecture qui a échoué pour une cause passagère est retentée une fois, et une seule. Un
 * jeton refusé se refuserait à l'identique au second essai.
 */
export function avecReprise<A extends readonly unknown[], R>(
  lire: (...demande: A) => Promise<R>,
  pause: Pause = attendre,
): (...demande: A) => Promise<R> {
  return async (...demande) => {
    try {
      return await lire(...demande);
    } catch (cause: unknown) {
      if (!passagere(cause)) {
        throw cause;
      }
      await pause(ESPACEMENT_MS);
      return lire(...demande);
    }
  };
}

/** Les deux formes sous lesquelles ces systèmes disent pourquoi ils refusent. */
const refusSchema = z.union([
  z.object({ message: z.string().min(1) }),
  z.object({ error: z.object({ message: z.string().min(1) }) }),
]);

export function raisonDuRefus(corps: unknown): string | undefined {
  const lu = refusSchema.safeParse(corps);
  if (!lu.success) {
    return undefined;
  }
  return "message" in lu.data ? lu.data.message : lu.data.error.message;
}

/** L'adresse d'une instance et un chemin, sans perdre le préfixe sous lequel elle est servie. */
export function adresseSous(base: string, chemin: string): URL {
  return new URL(`${base.replace(/\/+$/, "")}${chemin}`);
}

export async function lireJson(url: URL, init: RequestInit = {}): Promise<unknown> {
  const reponse = await fetch(url, {
    ...init,
    headers: { accept: "application/json", ...init.headers },
    // `fetch` n'a aucun délai par défaut : une réponse qui ne vient jamais gèlerait la
    // collecte entière, qui tourne la nuit sans personne pour la relancer.
    signal: AbortSignal.timeout(DELAI_MS),
  });

  if (!reponse.ok) {
    const raison = raisonDuRefus(await reponse.json().catch(() => null));
    throw new ErreurDeLecture(`${reponse.status} ${raison ?? reponse.statusText}`, reponse.status);
  }

  return reponse.json();
}

/** Les variables qu'un credential exige, et la phrase qui nomme celles qui manquent. */
export function variablesManquantes(
  variables: readonly (readonly [string, string | undefined])[],
): string | undefined {
  const manquantes = variables.filter(([, valeur]) => !valeur).map(([nom]) => nom);
  if (manquantes.length === 0) {
    return undefined;
  }
  const noms = new Intl.ListFormat("fr", { type: "conjunction" }).format(manquantes);
  return `${noms} ${manquantes.length > 1 ? "absentes" : "absente"} de l'environnement`;
}
