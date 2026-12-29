import { parse, stringify } from "yaml";

/**
 * Le scope tel qu'il se saisit dans un écran, une clé par ligne, dans la même écriture que
 * les profils de la politique. Rend `null` quand le texte ne donne pas des clés et des
 * valeurs. Un texte vide vaut un scope vide, que certains systèmes attendent.
 */
export function lireScopeSaisi(texte: string): Record<string, unknown> | null {
  let lu: unknown;
  try {
    lu = parse(texte) ?? {};
  } catch {
    return null;
  }

  return typeof lu === "object" && !Array.isArray(lu) ? (lu as Record<string, unknown>) : null;
}

/** L'inverse de `lireScopeSaisi`, pour préremplir ou afficher un scope déjà choisi. */
export function scopeEnTexte(scope: Record<string, unknown>): string {
  return Object.keys(scope).length === 0 ? "" : stringify(scope).trimEnd();
}
