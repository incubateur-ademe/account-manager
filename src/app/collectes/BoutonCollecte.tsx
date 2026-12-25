"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { Checkbox } from "@codegouvfr/react-dsfr/Checkbox";
import { useActionState, useState } from "react";

import { useListesApresEnvoi } from "@/ui/formulaire";

import { type EtatLancement, lancerCollecte } from "./actions";

interface Props {
  enCours: boolean;
  systemes: readonly { cle: string; nom: string }[];
}

export function BoutonCollecte({ enCours, systemes }: Props) {
  const [etat, formAction, pending] = useActionState<EtatLancement | null, FormData>(
    lancerCollecte,
    null,
  );
  const [choisis, setChoisis] = useState<readonly string[]>([]);
  const envois = useListesApresEnvoi(pending);

  return (
    <form action={formAction}>
      <Checkbox
        key={envois}
        small
        orientation="horizontal"
        legend="Systèmes à lire"
        hintText="Ne cochez rien pour les lire tous. Le référentiel des personnes est lu dans tous les cas."
        disabled={pending || enCours}
        options={systemes.map(({ cle, nom }) => ({
          label: nom,
          nativeInputProps: {
            name: "systeme",
            value: cle,
            checked: choisis.includes(cle),
            onChange: ({ currentTarget: { checked } }) =>
              setChoisis((avant) =>
                checked ? [...avant, cle] : avant.filter((autre) => autre !== cle),
              ),
          },
        }))}
      />

      <Button priority="primary" type="submit" disabled={pending || enCours}>
        {pending ? "Lancement…" : "Lancer une collecte"}
      </Button>

      {etat?.erreur ? (
        <p className={fr.cx("fr-error-text", "fr-mt-1v")} role="alert">
          {etat.erreur}
        </p>
      ) : null}
      {etat?.message ? (
        <p className={fr.cx("fr-valid-text", "fr-mt-1v")} role="status">
          {etat.message}
        </p>
      ) : null}
    </form>
  );
}
