"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Checkbox } from "@codegouvfr/react-dsfr/Checkbox";
import { Input } from "@codegouvfr/react-dsfr/Input";
import { Select } from "@codegouvfr/react-dsfr/Select";

import type { StepDirection } from "@/generated/prisma/enums";

import { MODELE } from "./redaction";
import type { SystemeOffert } from "./systemes";

export interface ValeursDAcces {
  accesSysteme: string;
  accesScope: string;
  accesAChoisir: boolean;
  accesEcheance: string;
}

/** La saisie d'un scope, la même dans l'éditeur et à l'application d'un modèle. */
export function ChampDeScope({
  label,
  name,
  valeur,
  onChange,
  formes,
}: {
  label: string;
  name: string;
  valeur: string;
  onChange: (valeur: string) => void;
  formes: readonly string[];
}) {
  return (
    <Input
      label={label}
      hintText={
        <>
          {MODELE.champs.accesScope}
          {formes.map((forme) => (
            <span key={forme} className={fr.cx("fr-hint-text")}>
              {forme}
            </span>
          ))}
        </>
      }
      textArea
      nativeTextAreaProps={{
        name,
        rows: 3,
        value: valeur,
        onChange: (evenement) => {
          onChange(evenement.target.value);
        },
      }}
    />
  );
}

/** L'accès qu'une étape ouvre ou retire, demandé par le seul modèle libre de l'incubateur. */
export function ChampsDAcces({
  valeurs,
  changer,
  sens,
  systemes,
  envoi,
}: {
  valeurs: ValeursDAcces;
  changer: (modification: Partial<ValeursDAcces>) => void;
  sens: Exclude<StepDirection, "NEUTRAL">;
  systemes: readonly SystemeOffert[];
  envoi: number;
}) {
  const entree = sens === "ENTRY";
  const retenu = systemes.find(({ cle }) => cle === valeurs.accesSysteme);

  return (
    <>
      <div className={fr.cx("fr-grid-row", "fr-grid-row--gutters")}>
        <div className={fr.cx("fr-col-12", "fr-col-md-6")}>
          <Select
            key={`acces-${sens}-${envoi}`}
            label={entree ? "Accès à ouvrir" : "Accès à retirer"}
            hint={entree ? MODELE.champs.accesAOuvrir : MODELE.champs.accesARetirer}
            nativeSelectProps={{
              name: "accesSysteme",
              value: valeurs.accesSysteme,
              onChange: (evenement) => {
                changer({ accesSysteme: evenement.target.value });
              },
            }}
          >
            <option value="">Aucun, l'étape se fait à la main</option>
            {entree ? null : <option value="*">Tous les systèmes</option>}
            {systemes
              .filter(({ octroi }) => octroi || !entree)
              .map(({ cle, libelle }) => (
                <option key={cle} value={cle}>
                  {libelle}
                </option>
              ))}
          </Select>
        </div>
        {entree && valeurs.accesSysteme !== "" ? (
          <div className={fr.cx("fr-col-12", "fr-col-md-6")}>
            <Input
              label="Échéance de l'accès, en jours"
              hintText={MODELE.champs.accesEcheance}
              nativeInputProps={{
                name: "accesEcheance",
                type: "number",
                step: 1,
                min: 1,
                value: valeurs.accesEcheance,
                onChange: (evenement) => {
                  changer({ accesEcheance: evenement.target.value });
                },
              }}
            />
          </div>
        ) : null}
      </div>

      {entree && valeurs.accesSysteme !== "" ? (
        <div className={fr.cx("fr-grid-row", "fr-grid-row--gutters")}>
          <div className={fr.cx("fr-col-12", "fr-col-md-6")}>
            <Checkbox
              small
              options={[
                {
                  label: "Choisir le scope au moment d'appliquer le modèle",
                  nativeInputProps: {
                    name: "accesAChoisir",
                    value: "oui",
                    checked: valeurs.accesAChoisir,
                    onChange: (evenement) => {
                      changer({ accesAChoisir: evenement.target.checked });
                    },
                  },
                },
              ]}
            />
          </div>
          {valeurs.accesAChoisir ? null : (
            <div className={fr.cx("fr-col-12", "fr-col-md-6")}>
              <ChampDeScope
                label="Scope"
                name="accesScope"
                valeur={valeurs.accesScope}
                onChange={(accesScope) => {
                  changer({ accesScope });
                }}
                formes={retenu?.formesDeScope ?? []}
              />
            </div>
          )}
        </div>
      ) : null}
    </>
  );
}
