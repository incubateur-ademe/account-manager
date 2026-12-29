import { CONNECTEURS, catalogueDOctroi } from "@/connectors";
import { type ChampDeScope, scopeAttendu } from "@/ui/connecteurs/scope-attendu";

/** Un système qu'une étape de modèle peut viser, tel que l'éditeur le propose. */
export interface SystemeOffert {
  cle: string;
  libelle: string;
  /** Faux quand l'outil n'y ouvre aucun accès : il ne se propose alors qu'au retrait. */
  octroi: boolean;
  /** Une ligne par forme de scope admise. */
  formesDeScope: readonly string[];
}

function forme(champs: readonly ChampDeScope[]): string {
  return champs.length === 0
    ? "Ce système n'attend aucune clé. Laissez vide."
    : champs
        .map(({ nom, requis, attendu }) => `${nom} (${attendu}${requis ? "" : ", facultatif"})`)
        .join(" ; ");
}

export function systemesOfferts(): readonly SystemeOffert[] {
  const catalogue = catalogueDOctroi();

  return CONNECTEURS.map(({ contract }) => {
    const attendu = scopeAttendu(contract.scopeSchema);
    return {
      cle: contract.key,
      libelle: contract.label,
      octroi: catalogue.find(({ key }) => key === contract.key)?.octroiDeclare === true,
      formesDeScope:
        attendu.etat === "illisible"
          ? []
          : attendu.variantes.length > 0
            ? attendu.variantes.map(({ libelle, champs }) => `${libelle} : ${forme(champs)}`)
            : [forme(attendu.champs)],
    };
  });
}
