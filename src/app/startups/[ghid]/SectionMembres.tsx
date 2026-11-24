import { fr } from "@codegouvfr/react-dsfr";
import { Accordion } from "@codegouvfr/react-dsfr/Accordion";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Badge } from "@codegouvfr/react-dsfr/Badge";
import Link from "next/link";

import { STATUT_A_TRAITER } from "@/app/personnes/[username]/libelles";
import { RetirerRattachement } from "@/app/personnes/[username]/RetirerRattachement";
import type { AccesDUnMembre } from "@/core/services-startup";
import type { MembreDeStartup, MembresRepartis, RattachementEchu } from "@/core/startups";
import { LIBELLE_STATUT } from "@/core/statut";
import { Absent } from "@/ui/Absent";
import { dateFr } from "@/ui/dates";
import { RATTACHEMENT_IDENTITE, SEVERITE_STATUT } from "@/ui/severites";
import { TableCustom } from "@/ui/TableCustom";

import { ANCRE_ANCIENS } from "./motifs";
import { type PersonneProposable, RattacherPersonne } from "./RattacherPersonne";

export interface LigneMembre extends MembreDeStartup {
  acces: AccesDUnMembre;
  /**
   * Celui du rattachement manuel que le noyau a retenu pour cette ligne, seul champ
   * que `RattachementManuel` ne porte pas et sans lequel le retrait n'a pas de prise.
   */
  idManuel: string | null;
}

export const gardeUnAcces = (membre: LigneMembre): boolean =>
  membre.acces.ici.length > 0 || membre.acces.ailleurs.length > 0;

function Personne({ username, fullname }: { username: string; fullname: string }) {
  return (
    <span>
      <Link href={`/personnes/${encodeURIComponent(username)}`}>{fullname}</Link>
      <br />
      <span className={fr.cx("fr-text--sm")}>{username}</span>
    </span>
  );
}

/**
 * Le statut ne se dit que s'il appelle un geste. Une échéance lointaine se lit déjà
 * dans la date, et un badge posé sur chaque ligne n'en distinguait plus aucune.
 */
function Echeance({ membre }: { membre: LigneMembre }) {
  const appelleUnGeste = STATUT_A_TRAITER[membre.statut] !== undefined;

  return (
    // Borné en largeur : une précision de rattachement est la plus longue chaîne du
    // tableau, et la colonne prenait sinon la moitié de l'écran pour une date.
    <span style={{ display: "inline-block", maxWidth: "22rem" }}>
      <span style={{ whiteSpace: "nowrap" }}>
        {membre.echeance ? dateFr.format(membre.echeance) : <Absent mention="aucune" />}
        {appelleUnGeste ? (
          <>
            {" "}
            <Badge as="span" severity={SEVERITE_STATUT[membre.statut]} small noIcon>
              {LIBELLE_STATUT[membre.statut]}
            </Badge>
          </>
        ) : null}
      </span>
      {/* Quand la collecte la rattache déjà, il n'ajoute pas la qualité de membre, mais
          l'échéance affichée est bien la plus lointaine des deux : le retirer peut donc
          avancer une coupure. */}
      {membre.manuel ? (
        <>
          <br />
          <span className={fr.cx("fr-text--sm")}>
            Rattachement manuel jusqu'au {dateFr.format(membre.manuel.until)}
            {membre.origine === "les-deux" ? ", en plus de la collecte" : null}
          </span>
        </>
      ) : null}
      {/* Couper ce rattachement ne la sortirait pas de l'incubateur : son appartenance
          passe aussi par une équipe, qui ne dépend d'aucune startup. */}
      {membre.parEquipe ? (
        <>
          <br />
          <span className={fr.cx("fr-text--sm")}>Rattachée aussi par une équipe transverse.</span>
        </>
      ) : null}
    </span>
  );
}

function AccesAuxServices({ acces }: { acces: AccesDUnMembre }) {
  if (acces.ici.length === 0) {
    return <Absent mention="aucun" />;
  }

  return (
    <span>
      {acces.ici.map((systeme, rang) => (
        <span key={systeme.systeme}>
          {rang > 0 ? <br /> : null}
          {systeme.systeme} : {systeme.roles.join(", ")}
          {systeme.incertains.map((methode) => (
            <span key={methode}>
              {" "}
              <Badge as="span" severity="warning" small noIcon>
                {RATTACHEMENT_IDENTITE[methode].libelle}
              </Badge>
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}

/**
 * `sansRessource` retire la colonne des services : tant qu'aucune ressource n'est
 * rattachée à la startup, elle dirait « aucun » à chaque ligne, et ce vide se lirait
 * comme une absence d'accès.
 */
function TableauDesMembres({
  membres,
  sansRessource,
}: {
  membres: readonly LigneMembre[];
  sansRessource: boolean;
}) {
  // Le tableau retire une colonne dont toutes les cellules sont nulles, mais une seule
  // cellule nulle y laisse un trou : la ligne s'arrête alors avant le bord, et son fond
  // avec elle.
  const avecRetrait = membres.some((membre) => membre.idManuel !== null);

  return (
    <TableCustom
      className={fr.cx("fr-mt-2w")}
      header={[
        { children: "Personne" },
        { children: "Échéance" },
        { children: sansRessource ? null : "Accès à ses services" },
        { children: sansRessource ? "Comptes" : "Comptes ailleurs" },
        { children: avecRetrait ? "" : null },
      ]}
      body={membres.map((membre) => ({
        key: membre.username,
        row: [
          { children: <Personne username={membre.username} fullname={membre.fullname} /> },
          {
            // Les cellules ne passent pas à la ligne par défaut, et une précision de
            // rattachement poussait alors les colonnes suivantes hors du tableau.
            style: { whiteSpace: "normal" },
            children: <Echeance membre={membre} />,
          },
          {
            // Des rôles en toutes lettres tiennent rarement sur une ligne.
            style: { whiteSpace: "normal", minWidth: "16rem" },
            children: sansRessource ? null : <AccesAuxServices acces={membre.acces} />,
          },
          {
            style: { whiteSpace: "normal" },
            children:
              membre.acces.ailleurs.length === 0 ? (
                <Absent mention="aucun" />
              ) : (
                membre.acces.ailleurs.join(", ")
              ),
          },
          {
            children: !avecRetrait ? null : membre.idManuel === null ? (
              ""
            ) : (
              <RetirerRattachement id={membre.idManuel} cible={membre.fullname} />
            ),
          },
        ],
      }))}
    />
  );
}

export function SectionMembres({
  ghid,
  nomStartup,
  groupes,
  echus,
  sansRessource,
  collecteJamaisFaite,
  sortieLe,
  personnesProposables,
}: {
  ghid: string;
  nomStartup: string;
  groupes: MembresRepartis<LigneMembre>;
  echus: readonly RattachementEchu[];
  /** Vrai tant qu'aucune ressource collectée n'est rattachée à cette startup. */
  sansRessource: boolean;
  collecteJamaisFaite: boolean;
  /** Date à laquelle l'incubateur a cessé de rendre cette startup, s'il l'a fait. */
  sortieLe: Date | null;
  personnesProposables: readonly PersonneProposable[];
}) {
  const { equipe, anciensAvecAcces, anciensSansAcces } = groupes;
  const aucunMembre = equipe.length + anciensAvecAcces.length + anciensSansAcces.length === 0;

  return (
    <section>
      <div className={fr.cx("fr-grid-row", "fr-grid-row--middle")}>
        <div className={fr.cx("fr-col")}>
          <h2 className={fr.cx("fr-h5", "fr-mb-0")}>Membres</h2>
        </div>
        <RattacherPersonne ghid={ghid} nomStartup={nomStartup} personnes={personnesProposables} />
      </div>

      {aucunMembre ? (
        collecteJamaisFaite ? (
          <Alert
            className={fr.cx("fr-mt-2w")}
            severity="info"
            small
            description="Aucune collecte du référentiel des personnes n'a encore abouti. Cette liste ne dit rien des personnes rattachées à cette startup."
          />
        ) : sortieLe ? (
          // Le vide d'une startup sortie ne prouve rien, et c'est arithmétique : la
          // collecte ne retient d'une personne que les startups de l'incubateur, donc
          // le passage même qui a daté cette sortie a retiré ce ghid de tous ceux
          // qu'elle voit encore. Ne survivent ici que les personnes elles-mêmes sorties
          // du référentiel, dont la fiche a cessé d'être réécrite, et les rattachements
          // posés à la main.
          <Alert
            className={fr.cx("fr-mt-2w")}
            severity="warning"
            small
            description="Cette startup a quitté l'incubateur, et la collecte ne lui rattache plus personne. Ne restent ici que les personnes sorties du référentiel et celles rattachées à la main. Pour les accès qui survivent, voyez la file des constats."
          />
        ) : (
          <p className={fr.cx("fr-mt-2w")}>Aucune personne n'est rattachée à cette startup.</p>
        )
      ) : (
        <>
          {sansRessource ? (
            <p className={fr.cx("fr-text--sm", "fr-mt-2w", "fr-mb-0")}>
              Aucune ressource n'est rattachée à cette startup.{" "}
              <Link
                className={fr.cx("fr-link", "fr-text--sm")}
                href={`/startups/${encodeURIComponent(ghid)}/services`}
              >
                Rattacher ses équipes et ses projets
              </Link>
            </p>
          ) : null}

          {equipe.length === 0 ? (
            <p className={fr.cx("fr-mt-2w")}>Aucun membre en cours de mission.</p>
          ) : (
            <TableauDesMembres membres={equipe} sansRessource={sansRessource} />
          )}

          {anciensAvecAcces.length > 0 ? (
            <>
              <h3 className={fr.cx("fr-h6", "fr-mt-4w", "fr-mb-0")} id={ANCRE_ANCIENS}>
                Anciens membres qui gardent des accès
              </h3>
              <TableauDesMembres membres={anciensAvecAcces} sansRessource={sansRessource} />
            </>
          ) : null}

          {anciensSansAcces.length > 0 ? (
            <Accordion
              className={fr.cx("fr-mt-4w")}
              titleAs="h3"
              label={`Anciens membres sans accès (${anciensSansAcces.length})`}
            >
              <TableCustom
                compact
                header={[{ children: "Personne" }, { children: "Échéance" }]}
                body={anciensSansAcces.map((ancien) => ({
                  key: ancien.username,
                  row: [
                    {
                      children: <Personne username={ancien.username} fullname={ancien.fullname} />,
                    },
                    {
                      children: ancien.echeance ? (
                        dateFr.format(ancien.echeance)
                      ) : (
                        <Absent mention="aucune" />
                      ),
                    },
                  ],
                }))}
              />
            </Accordion>
          ) : null}
        </>
      )}

      {/* Un rattachement que le temps a rattrapé ne se retrouve nulle part ailleurs :
          la personne a simplement quitté la liste, sans que rien ne le date. */}
      {echus.length > 0 ? (
        <Accordion
          className={fr.cx("fr-mt-2w")}
          titleAs="h3"
          label={`Rattachements manuels expirés (${echus.length})`}
        >
          <TableCustom
            compact
            header={[{ children: "Personne" }, { children: "Jusqu'au" }]}
            body={echus.map((echu) => ({
              key: echu.username,
              row: [
                { children: <Personne username={echu.username} fullname={echu.fullname} /> },
                { children: dateFr.format(echu.rattachement.until) },
              ],
            }))}
          />
        </Accordion>
      ) : null}
    </section>
  );
}
