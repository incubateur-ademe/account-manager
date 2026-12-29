"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { Checkbox } from "@codegouvfr/react-dsfr/Checkbox";
import { useActionState, useState } from "react";

import { appliquerModele, type EtatDossier } from "@/app/dossiers/actions";
import { ChampDeScope } from "@/app/modeles/ChampsDAcces";
import type { DemandeDeModele, Propositions, RetraitPropose } from "@/app/modeles/propositions";
import { useListesApresEnvoi } from "@/ui/formulaire";

interface Case {
  valeur: string;
  libelle: string;
  precision: string;
}

function Cases({
  nom,
  legende,
  aide,
  cases,
  choisis,
  onChoix,
}: {
  nom: string;
  legende: string;
  aide?: string;
  cases: readonly Case[];
  choisis: readonly string[];
  onChoix: (choisis: readonly string[]) => void;
}) {
  return (
    <Checkbox
      small
      legend={legende}
      {...(aide === undefined ? {} : { hintText: aide })}
      options={cases.map(({ valeur, libelle, precision }) => ({
        label: libelle,
        hintText: precision,
        nativeInputProps: {
          name: nom,
          value: valeur,
          checked: choisis.includes(valeur),
          onChange: (evenement) => {
            const { checked } = evenement.currentTarget;
            onChoix(checked ? [...choisis, valeur] : choisis.filter((choisi) => choisi !== valeur));
          },
        },
      }))}
    />
  );
}

function casesDesRetraits(retraits: readonly RetraitPropose[]): readonly Case[] {
  return retraits.map(({ id, systeme, ressource, role, compte }) => ({
    valeur: id,
    libelle: `${systeme}, ${ressource}`,
    precision: `Rôle ${role}, compte ${compte}`,
  }));
}

export function ChoixDesAcces({
  username,
  demande,
  profils,
  scopes,
  accesDeProfil,
  retraits,
}: Propositions & {
  username: string;
  demande: DemandeDeModele;
  profils: readonly string[];
}) {
  const [etat, formAction, pending] = useActionState<EtatDossier | null, FormData>(
    appliquerModele,
    null,
  );
  const envoi = useListesApresEnvoi(pending);
  const [saisies, setSaisies] = useState<Readonly<Record<string, string>>>({});
  const [ouverts, setOuverts] = useState<readonly string[]>([]);
  const [retires, setRetires] = useState<readonly string[]>([]);

  const rattaches = retraits.filter(({ rattache }) => rattache);
  const autres = retraits.filter(({ rattache }) => !rattache);

  return (
    <form action={formAction}>
      <input type="hidden" name="username" value={username} />
      <input type="hidden" name="modele" value={demande.templateId} />
      <input type="hidden" name="quittee" value={demande.quittee ?? ""} />
      <input type="hidden" name="rejointe" value={demande.rejointe ?? ""} />
      <input type="hidden" name="choisi" value="1" />
      {profils.map((cle) => (
        <input key={cle} type="hidden" name="profil" value={cle} />
      ))}

      <div key={envoi}>
        {scopes.length + accesDeProfil.length > 0 ? (
          <section className={fr.cx("fr-mb-4w")}>
            <h2 className={fr.cx("fr-h4")}>Accès à ouvrir</h2>
            {scopes.map(({ etape, titre, systeme, formes }) => (
              <ChampDeScope
                key={etape}
                label={`${titre} (${systeme})`}
                name={`scope:${etape}`}
                valeur={saisies[etape] ?? ""}
                onChange={(valeur) => {
                  setSaisies((avant) => ({ ...avant, [etape]: valeur }));
                }}
                formes={formes}
              />
            ))}
            {accesDeProfil.length > 0 ? (
              <Cases
                nom="acces"
                legende="Accès des profils"
                aide="Cochez les accès à ouvrir. Les autres n'entrent pas dans le plan."
                cases={accesDeProfil.map(({ cle, profil, systeme, scope, dejaPresent }) => ({
                  valeur: cle,
                  libelle: `${systeme}, profil ${profil}${dejaPresent ? " (déjà présent)" : ""}`,
                  precision: scope.trim().replaceAll("\n", ", "),
                }))}
                choisis={ouverts}
                onChoix={setOuverts}
              />
            ) : null}
          </section>
        ) : null}

        {retraits.length > 0 ? (
          <section className={fr.cx("fr-mb-4w")}>
            <h2 className={fr.cx("fr-h4")}>Accès à retirer</h2>
            {rattaches.length > 0 ? (
              <Cases
                nom="retrait"
                legende="Accès de la startup quittée"
                cases={casesDesRetraits(rattaches)}
                choisis={retires}
                onChoix={setRetires}
              />
            ) : null}
            {autres.length > 0 ? (
              <Cases
                nom="retrait"
                legende="Autres accès de la personne"
                cases={casesDesRetraits(autres)}
                choisis={retires}
                onChoix={setRetires}
              />
            ) : null}
          </section>
        ) : null}
      </div>

      <Button type="submit" priority="primary" disabled={pending}>
        {pending ? "Calcul du plan…" : "Ouvrir le dossier"}
      </Button>
      {etat?.erreur ? (
        <p className={fr.cx("fr-error-text", "fr-mt-1v")} role="alert">
          {etat.erreur}
        </p>
      ) : null}
    </form>
  );
}
