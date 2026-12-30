"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Badge } from "@codegouvfr/react-dsfr/Badge";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { createModal } from "@codegouvfr/react-dsfr/Modal";
import { useId, useState } from "react";

import type { PropositionDeMachine } from "@/core/compte-de-service";
import type { SuggestionRattachement } from "@/core/suggestion-rattachement";
import type { Suggestion } from "@/ui/ChampAvecListe";
import { useCleDOuverture } from "@/ui/modale";
import { TableCustom } from "@/ui/TableCustom";

import { Rattacher } from "./Rattacher";
import { LOT_ISOLES } from "./redaction-lot";
import { propositionUnique, TraitementEnLot } from "./TraitementEnLot";

export interface LigneCompteIsole {
  id: string;
  systeme: string;
  handle: string;
  tolere: string | null;
  ressemblance: boolean;
  /** Qui pourrait détenir ce compte, recalculé à chaque affichage et jamais écrit. */
  propositions: readonly SuggestionRattachement[];
  acces: readonly string[];
  /** Ce que le connecteur sait du compte, rendu tel quel et jamais interprété. */
  metadonnees: readonly { libelle: string; valeur: string }[];
  /**
   * Ce qu'un compte de service déclaré depuis ce compte porterait, déduit du système qui
   * l'a relevé. Nul quand aucun connecteur enregistré ne sert ce système : la déclaration
   * n'a alors nulle part où ranger la machine, et l'écran ne l'offre pas.
   */
  machine: PropositionDeMachine | null;
  vuDepuis: string;
  vuEncore: string;
}

/** La personne que la confirmation en lot retiendrait : elle se lit avant de cocher. */
function Proposition({ ligne }: { ligne: LigneCompteIsole }) {
  const proposition = propositionUnique(ligne);
  return proposition === null ? null : (
    <>
      <br />
      <span className={fr.cx("fr-text--sm")}>
        {LOT_ISOLES.proposition(proposition.fullname, proposition.username)}
      </span>
    </>
  );
}

const modale = createModal({ id: "traiter-compte-isole", isOpenedByDefault: false });

/**
 * Les deux formulaires vivent dans une modale, et non dans chaque ligne.
 *
 * Dépliés, ils portaient leurs deux libellés et leurs deux textes d'aide sur chacune
 * des treize lignes, pour des hauteurs de près de trois cents pixels. La modale les
 * dit une fois.
 *
 * Elle porte aussi les accès constatés du compte : c'est en les regardant qu'on
 * décide, et les laisser dans la ligne obligerait à les mémoriser avant de cliquer.
 */
export function FileDesComptesIsoles({
  lignes,
  cibles,
}: {
  lignes: readonly LigneCompteIsole[];
  cibles: readonly Suggestion[];
}) {
  const [choisi, setChoisi] = useState<LigneCompteIsole | null>(null);
  const ouverture = useCleDOuverture(modale);
  const idCase = useId();

  const [systeme, setSysteme] = useState("");
  const [cochees, setCochees] = useState<ReadonlySet<string>>(new Set());

  const systemes = [...new Set(lignes.map((ligne) => ligne.systeme))];
  // Le dernier compte d'un système traité fait disparaître ce système de la liste : le
  // filtre retombe alors sur tous, faute de quoi la file paraîtrait vide.
  const filtre = systemes.includes(systeme) ? systeme : "";
  const visibles = filtre === "" ? lignes : lignes.filter((ligne) => ligne.systeme === filtre);
  // Recoupée avec les lignes affichées : un compte traité quitte la file, et sa case avec.
  const selection = visibles.filter((ligne) => cochees.has(ligne.id));

  const basculer = (id: string) => {
    setCochees((avant) => {
      const apres = new Set(avant);
      if (!apres.delete(id)) {
        apres.add(id);
      }
      return apres;
    });
  };

  return (
    <>
      <TraitementEnLot
        nombre={lignes.length}
        systemes={systemes}
        systeme={filtre}
        onSysteme={(choix) => {
          setSysteme(choix);
          setCochees(new Set());
        }}
        selection={selection}
        cibles={cibles}
        onToutCocher={() => {
          setCochees(new Set(visibles.map((ligne) => ligne.id)));
        }}
        onToutDecocher={() => {
          setCochees(new Set());
        }}
      />

      {lignes.length === 0 ? (
        <p>Aucun compte isolé.</p>
      ) : (
        <TableCustom
          header={[
            {
              children: <span className={fr.cx("fr-sr-only")}>{LOT_ISOLES.colonneSelection}</span>,
            },
            { children: "Système" },
            { children: "Compte" },
            { children: "Accès constatés" },
            { children: "Vu" },
            { children: "" },
          ]}
          body={visibles.map((ligne) => ({
            key: ligne.id,
            row: [
              {
                children: (
                  <div className={fr.cx("fr-checkbox-group", "fr-checkbox-group--sm")}>
                    <input
                      type="checkbox"
                      id={`${idCase}-${ligne.id}`}
                      checked={cochees.has(ligne.id)}
                      onChange={() => {
                        basculer(ligne.id);
                      }}
                    />
                    <label className={fr.cx("fr-label")} htmlFor={`${idCase}-${ligne.id}`}>
                      <span className={fr.cx("fr-sr-only")}>
                        Sélectionner {ligne.handle}, {ligne.systeme}
                      </span>
                    </label>
                  </div>
                ),
              },
              { children: ligne.systeme },
              {
                children: (
                  <div>
                    <strong>{ligne.handle}</strong>
                    {ligne.ressemblance ? (
                      <>
                        <br />
                        <Badge severity="warning" small noIcon>
                          Ressemblance non confirmée
                        </Badge>
                      </>
                    ) : null}
                    <Proposition ligne={ligne} />
                    {ligne.tolere === null ? null : (
                      <>
                        <br />
                        <Badge severity="info" small noIcon>
                          {ligne.tolere}
                        </Badge>
                      </>
                    )}
                  </div>
                ),
              },
              {
                children: (
                  <span className={fr.cx("fr-text--sm")}>
                    {ligne.acces.length === 0
                      ? "aucun"
                      : ligne.acces.length === 1
                        ? ligne.acces[0]
                        : `${ligne.acces[0]}, et ${ligne.acces.length - 1} autre${
                            ligne.acces.length > 2 ? "s" : ""
                          }`}
                  </span>
                ),
              },
              {
                children: (
                  <span className={fr.cx("fr-text--sm")}>
                    depuis le {ligne.vuDepuis}
                    <br />
                    encore le {ligne.vuEncore}
                  </span>
                ),
              },
              {
                children: (
                  <Button
                    priority="secondary"
                    size="small"
                    nativeButtonProps={{
                      ...modale.buttonProps,
                      onClick: () => {
                        setChoisi(ligne);
                      },
                    }}
                  >
                    Traiter
                  </Button>
                ),
              },
            ],
          }))}
        />
      )}

      <modale.Component titleAs="h2" title="À qui appartient ce compte" size="large">
        {choisi === null ? null : (
          <>
            {/* Un `div` et non un `p` : le badge du système de design rend lui-même un
                `p`, et l'imbriquer dans un autre est du HTML invalide que React refuse
                d'hydrater. L'écran se rend côté serveur puis meurt au réveil, ce qui ne
                se voit pas en lisant le composant. */}
            <div className={fr.cx("fr-mb-1w")}>
              <strong>
                {choisi.systeme} : {choisi.handle}
              </strong>
              {choisi.ressemblance ? (
                <>
                  {" "}
                  <Badge severity="warning" small noIcon>
                    Ressemblance non confirmée
                  </Badge>
                </>
              ) : null}
            </div>
            <p className={fr.cx("fr-text--sm", "fr-mb-1v")}>
              Observé depuis le {choisi.vuDepuis}, encore le {choisi.vuEncore}.
            </p>
            <p className={fr.cx("fr-text--sm", "fr-mb-1v")}>
              <strong>Accès constatés</strong>
            </p>
            {choisi.acces.length === 0 ? (
              <p className={fr.cx("fr-text--sm", "fr-mb-1w")}>aucun</p>
            ) : (
              <ul className={fr.cx("fr-text--sm", "fr-mb-1w")}>
                {choisi.acces.map((acces) => (
                  <li key={acces}>{acces}</li>
                ))}
              </ul>
            )}
            {choisi.metadonnees.length > 0 ? (
              <ul className={fr.cx("fr-text--sm", "fr-mb-1w")}>
                {choisi.metadonnees.map((metadonnee) => (
                  // La valeur entre dans la clé : le connecteur écrit ce qu'il veut, et
                  // rien ne lui interdit de répéter un libellé pour deux valeurs.
                  <li key={`${metadonnee.libelle}:${metadonnee.valeur}`}>
                    {metadonnee.libelle} : {metadonnee.valeur}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className={fr.cx("fr-text--sm")}>
              Un compte rattaché à la main pourra justifier une révocation, et le rattachement est
              journalisé avec votre nom. Le plus souvent, il manque une fiche.
            </p>
            <Rattacher
              key={`${ouverture}:${choisi.id}`}
              id={choisi.id}
              cibles={cibles}
              propositions={choisi.propositions}
              machine={choisi.machine}
              onSucces={modale.close}
            />
          </>
        )}
      </modale.Component>
    </>
  );
}
