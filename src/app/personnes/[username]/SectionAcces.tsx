import { fr } from "@codegouvfr/react-dsfr";
import { Badge } from "@codegouvfr/react-dsfr/Badge";

import type { LigneDAcces } from "@/core/acces";
import { dateFr } from "@/ui/dates";
import { RATTACHEMENT_IDENTITE } from "@/ui/severites";
import { TableCustom } from "@/ui/TableCustom";

export function SectionAcces({ lignes }: { lignes: readonly LigneDAcces[] }) {
  if (lignes.length === 0) {
    return null;
  }

  return (
    <section className={fr.cx("fr-mt-4w")}>
      <h2 className={fr.cx("fr-h5")}>Accès</h2>

      <TableCustom
        compact
        header={[
          { children: "Système" },
          { children: "Compte" },
          { children: "Ressource" },
          { children: "Rôle" },
          { children: "Constaté depuis" },
        ]}
        body={lignes.map((ligne) => {
          const rattachement = RATTACHEMENT_IDENTITE[ligne.rattachement];
          return {
            key: `${ligne.systeme}|${ligne.compte}|${ligne.ressource}|${ligne.role}`,
            row: [
              { children: ligne.systeme },
              {
                children: (
                  <span>
                    {ligne.compte}
                    {rattachement.sur ? null : (
                      <>
                        <br />
                        <Badge severity="warning" small noIcon>
                          {rattachement.libelle}
                        </Badge>
                      </>
                    )}
                  </span>
                ),
              },
              {
                children: ligne.url ? (
                  <a
                    href={ligne.url}
                    target="_blank"
                    rel="noreferrer"
                    title={`${ligne.ressource}, nouvelle fenêtre`}
                  >
                    {ligne.ressource}
                  </a>
                ) : (
                  ligne.ressource
                ),
              },
              { children: ligne.role },
              { children: dateFr.format(ligne.constateDepuis) },
            ],
          };
        })}
      />
    </section>
  );
}
