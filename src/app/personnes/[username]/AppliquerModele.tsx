"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { createModal } from "@codegouvfr/react-dsfr/Modal";
import { Select } from "@codegouvfr/react-dsfr/Select";
import { useActionState, useState } from "react";
import { appliquerModele, type EtatDossier } from "@/app/dossiers/actions";
import { CasesDeProfils, casesDesEtapes } from "@/app/dossiers/FormulaireOuverture";
import { LIBELLE_DOSSIER } from "@/core/libelle-dossier";
import style from "@/ui/Actions.module.css";
import { Aide } from "@/ui/Aide";
import { useListesApresEnvoi } from "@/ui/formulaire";
import { useCleDOuverture } from "@/ui/modale";
import type { ChoixDeProfils } from "@/ui/profils";

const modale = createModal({ id: "appliquer-modele", isOpenedByDefault: false });

export interface ModeleApplicable {
  id: string;
  nom: string;
}

export interface StartupProposee {
  ghid: string;
  nom: string;
  /** Ne se rejoint plus, et se quitte encore. */
  disparue: boolean;
}

interface Proprietes {
  username: string;
  modeles: readonly ModeleApplicable[];
  startups: readonly StartupProposee[];
  profils: ChoixDeProfils;
}

function ChoixDeStartup({
  nom,
  libelle,
  startups,
  valeur,
  onChoix,
}: {
  nom: string;
  libelle: string;
  startups: readonly StartupProposee[];
  valeur: string;
  onChoix: (ghid: string) => void;
}) {
  return (
    <Select
      label={libelle}
      nativeSelectProps={{
        name: nom,
        value: valeur,
        onChange: (evenement) => onChoix(evenement.target.value),
      }}
    >
      <option value="">Aucune</option>
      {startups.map((startup) => (
        <option key={startup.ghid} value={startup.ghid}>
          {startup.disparue ? `${startup.nom} (disparue)` : startup.nom}
        </option>
      ))}
    </Select>
  );
}

export function FormulaireModele({ username, modeles, startups, profils }: Proprietes) {
  const [etat, formAction, pending] = useActionState<EtatDossier | null, FormData>(
    appliquerModele,
    null,
  );
  const envoi = useListesApresEnvoi(pending);
  const [modele, setModele] = useState("");
  const [quittee, setQuittee] = useState("");
  const [rejointe, setRejointe] = useState("");
  const [choisis, setChoisis] = useState<readonly string[]>([]);

  return (
    <>
      <p className={fr.cx("fr-text--sm")}>{LIBELLE_DOSSIER.CUSTOM.ouvertureExplication}</p>

      <form action={formAction}>
        <input type="hidden" name="username" value={username} />
        <div key={envoi}>
          <Select
            label="Modèle"
            nativeSelectProps={{
              name: "modele",
              required: true,
              value: modele,
              onChange: (evenement) => setModele(evenement.target.value),
            }}
          >
            <option value="" disabled>
              Choisissez un modèle
            </option>
            {modeles.map(({ id, nom }) => (
              <option key={id} value={id}>
                {nom}
              </option>
            ))}
          </Select>
          <p className={fr.cx("fr-text--sm", "fr-mb-1w")}>
            Les deux startups sont facultatives. Sans choix, les startups actuelles de la personne
            apportent leurs étapes.
          </p>
          <ChoixDeStartup
            nom="quittee"
            libelle="Startup quittée"
            startups={startups}
            valeur={quittee}
            onChoix={setQuittee}
          />
          <ChoixDeStartup
            nom="rejointe"
            libelle="Startup rejointe"
            startups={startups.filter(({ disparue }) => !disparue)}
            valeur={rejointe}
            onChoix={setRejointe}
          />
        </div>
        <CasesDeProfils
          cases={casesDesEtapes(profils)}
          legende="Profils"
          aide="Facultatif. Chaque profil coché ajoute ses étapes, et ses accès se choisissent ensuite."
          choisis={choisis}
          onChoix={setChoisis}
          pending={pending}
        />
        <Button type="submit" priority="primary" disabled={pending}>
          {pending ? "Calcul du plan…" : "Continuer"}
        </Button>
        {etat?.erreur ? (
          <p className={fr.cx("fr-error-text", "fr-mt-1v")} role="alert">
            {etat.erreur}
          </p>
        ) : null}
      </form>
    </>
  );
}

export function AppliquerModele({
  empechement,
  ...formulaire
}: Proprietes & {
  /** Pourquoi le geste est inerte, ou `null` quand il s'offre. */
  empechement: string | null;
}) {
  const ouverture = useCleDOuverture(modale);
  const mots = LIBELLE_DOSSIER.CUSTOM;

  return (
    <>
      <span className={style["geste"]}>
        <Button
          className={fr.cx("fr-mr-1v")}
          priority="secondary"
          size="small"
          {...(empechement === null
            ? { nativeButtonProps: modale.buttonProps }
            : { nativeButtonProps: { type: "button" as const, disabled: true } })}
        >
          {mots.ouvrir}
        </Button>
        <Aide>{empechement ?? mots.aideOuverture}</Aide>
      </span>

      {empechement === null ? (
        <modale.Component titleAs="h2" title={mots.ouvrir}>
          <FormulaireModele key={ouverture} {...formulaire} />
        </modale.Component>
      ) : null}
    </>
  );
}
