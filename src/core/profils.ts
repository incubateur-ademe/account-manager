/**
 * Ordre par point de code et non selon la langue : il décide de l'ordre des étapes, donc de
 * l'empreinte du plan, et ne doit pas bouger avec la version d'ICU de la machine.
 */
export function comparerClesDeProfil(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

/** La liste de profils telle qu'un dossier la porte : triée et sans doublon. */
export function clesDeProfils(cles: readonly string[]): string[] {
  return [...new Set(cles)].sort(comparerClesDeProfil);
}
