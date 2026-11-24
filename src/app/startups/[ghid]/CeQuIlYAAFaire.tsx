import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import Link from "next/link";

import type { MotifDAction } from "@/app/personnes/[username]/motifs";

/**
 * Le même bloc que sur la fiche d'une personne, sans ses modales : ici chaque motif
 * renvoie vers l'écran où il se traite.
 */
export function CeQuIlYAAFaire({ motifs }: { motifs: readonly MotifDAction[] }) {
  if (motifs.length === 0) {
    return null;
  }

  return (
    <section className={fr.cx("fr-mb-4w")} aria-labelledby="a-faire">
      <h2 className={fr.cx("fr-h5")} id="a-faire">
        Ce qu'il y a à faire
      </h2>
      {motifs.map((motif) => (
        <Alert
          key={motif.cle}
          className={fr.cx("fr-mb-1w")}
          severity={motif.severite}
          small
          description={
            <>
              <strong>{motif.titre}</strong> {motif.description}
              {motif.lien ? (
                <>
                  {" "}
                  <Link className={fr.cx("fr-link", "fr-text--sm")} href={motif.lien.href}>
                    {motif.lien.libelle}
                  </Link>
                </>
              ) : null}
            </>
          }
        />
      ))}
    </section>
  );
}
