import type { EtapesDeModeles } from "@/core/modele-plan";
import { assembler } from "@/core/plan";

export interface EtapeDejaDemandee {
  titre: string;
  /** Vrai quand l'exemplaire retenu n'attend pas le second regard que celui-ci posait. */
  sansControle: boolean;
}

/**
 * Les étapes de la startup qu'un plan écarterait parce que l'incubateur demande déjà le
 * même geste.
 *
 * L'assemblage du cœur en décide, celui-là même qui calcule un plan : comparer des
 * titres ici ferait une seconde règle, qui divergerait de la première le jour où la clé
 * d'une étape cesse de suivre son titre.
 */
export function etapesDejaDemandees(declarees: EtapesDeModeles, ghid: string): EtapeDejaDemandee[] {
  return assembler({ origines: declarees.origines })
    .ecartees.filter(({ origine }) => origine === `modele:startup:${ghid}`)
    .map(({ etape, raison }) => ({
      titre: etape.label,
      sansControle: raison === "doublon-sans-controle",
    }));
}
