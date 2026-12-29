import { fr } from "@codegouvfr/react-dsfr";
import Link from "next/link";

import { cheminDuModeleLibre } from "@/core/modele-plan";

import { Editeur } from "./Editeur";
import type { ComplementDUnModele } from "./lecture";
import { MODELE } from "./redaction";

/**
 * Ce qu'un propriétaire ajoute aux modèles libres, une section par modèle.
 *
 * Seule une startup dépend de l'autorisation : un profil appartient à l'incubateur. Un
 * modèle qui lui est fermé garde sa section tant qu'elle y a des étapes, sans quoi elles
 * sortiraient des plans sans que personne ne puisse les relire.
 */
export function ComplementsDesModelesLibres({
  proprietaire,
  complements,
  responsables,
  soumisALAutorisation = false,
}: {
  proprietaire: string;
  complements: readonly ComplementDUnModele[];
  responsables: readonly string[];
  soumisALAutorisation?: boolean;
}) {
  const ferme = (modele: ComplementDUnModele) =>
    soumisALAutorisation && !modele.startupsPeuventCompleter;
  const affiches = complements.filter((modele) => !ferme(modele) || modele.etapes.length > 0);
  const fermes = complements.filter((modele) => ferme(modele) && modele.etapes.length === 0);

  return (
    <>
      {affiches.map((modele) => (
        <section key={modele.id} className={fr.cx("fr-mt-6w")}>
          <h2 className={fr.cx("fr-h4")}>{modele.nom}</h2>
          <p>
            {ferme(modele) ? `${MODELE.neutralisees(modele.etapes.length, "ici")} ` : null}
            <Link href={cheminDuModeleLibre(modele.id)}>Voir les étapes de l'incubateur</Link>
          </p>

          <Editeur
            proprietaire={proprietaire}
            modele={{ libre: modele.id }}
            etapes={modele.etapes}
            responsables={responsables}
          />
        </section>
      ))}

      {fermes.length > 0 ? (
        <section className={fr.cx("fr-mt-6w")}>
          <h2 className={fr.cx("fr-h4")}>Modèles fermés aux startups</h2>
          <ul>
            {fermes.map((modele) => (
              <li key={modele.id}>
                <Link href={cheminDuModeleLibre(modele.id)}>{modele.nom}</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
