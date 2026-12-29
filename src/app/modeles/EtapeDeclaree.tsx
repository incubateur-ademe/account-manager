import { fr } from "@codegouvfr/react-dsfr";
import { Badge } from "@codegouvfr/react-dsfr/Badge";

import { LIBELLE_ACTEUR, LIBELLE_NATURE, LIBELLE_SENS } from "@/core/libelle-dossier";
import { SENS_DU_MODELE } from "@/core/sens-etape";
import type { TemplateKind } from "@/generated/prisma/enums";

import type { EtapeAffichee } from "./lecture";
import { accesLisible, delaiLisible } from "./redaction";

/**
 * Ce qu'une étape déclarée demande, tel qu'il se lit. Le même rendu là où elle s'édite
 * et là où elle ne fait que se lire, pour qu'une étape de l'incubateur ne change pas de
 * visage en passant sur la fiche d'une startup.
 */
export function EtapeDeclaree({
  etape,
  moment,
}: {
  etape: Omit<EtapeAffichee, "id">;
  moment: TemplateKind;
}) {
  return (
    <>
      <strong>{etape.titre}</strong>{" "}
      {etape.risque === "HIGH" ? (
        <Badge severity="error" small noIcon>
          risque élevé
        </Badge>
      ) : null}{" "}
      {etape.saisie ? (
        <Badge severity="info" small noIcon>
          {etape.saisie.obligatoire ? "valeur exigée" : "valeur demandée"}
        </Badge>
      ) : null}{" "}
      {etape.acteur === "OPERATOR" ? null : (
        <Badge severity="info" small noIcon>
          à {LIBELLE_ACTEUR[etape.acteur]}
        </Badge>
      )}{" "}
      {etape.controleur ? (
        <Badge severity="new" small noIcon>
          relue par {LIBELLE_ACTEUR[etape.controleur]}
        </Badge>
      ) : null}{" "}
      {etape.nature === "ACTION" ? null : (
        <Badge severity="info" small noIcon>
          {LIBELLE_NATURE[etape.nature]}
        </Badge>
      )}{" "}
      {etape.sens === SENS_DU_MODELE[moment] ? null : (
        <Badge severity="new" small noIcon>
          {LIBELLE_SENS[etape.sens]}
        </Badge>
      )}
      <p className={fr.cx("fr-text--sm", "fr-mb-1v", "fr-mt-1v")}>
        <em>Terminé quand : {etape.critere}</em>
      </p>
      {etape.delai === null &&
      etape.responsable === null &&
      etape.remplaceePar === null &&
      etape.acces === null ? null : (
        <ul className={fr.cx("fr-text--sm", "fr-mb-1v", "fr-mt-0")}>
          {etape.delai === null ? null : <li>Délai : {delaiLisible(etape.delai)}</li>}
          {etape.responsable === null ? null : <li>Responsable : {etape.responsable}</li>}
          {etape.acces === null ? null : <li>{accesLisible(etape.acces, etape.scopeSaisi)}</li>}
          {etape.remplaceePar === null ? null : <li>Remplacée par : {etape.remplaceePar}</li>}
        </ul>
      )}
    </>
  );
}
