/**
 * La liste de profils telle qu'un dossier la porte : triée et sans doublon.
 *
 * Tri par point de code et non selon la langue : il décide de l'ordre des étapes, donc de
 * l'empreinte du plan, et ne doit pas bouger avec la version d'ICU de la machine.
 */
export function clesDeProfils(cles: readonly string[]): string[] {
  return [...new Set(cles)].sort();
}
