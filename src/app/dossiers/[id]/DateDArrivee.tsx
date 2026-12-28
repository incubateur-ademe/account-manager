"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { Input } from "@codegouvfr/react-dsfr/Input";
import { useActionState, useState } from "react";

import { corrigerDateDArrivee, type EtatAction } from "./actions";

export function DateDArrivee({ dossierId, date }: { dossierId: string; date: string }) {
  const [etat, formAction, pending] = useActionState<EtatAction | null, FormData>(
    corrigerDateDArrivee,
    null,
  );
  const [saisie, setSaisie] = useState(date);

  return (
    <form action={formAction} className={fr.cx("fr-mb-3w")}>
      <input type="hidden" name="dossierId" value={dossierId} />
      <Input
        label="Date d'arrivée"
        hintText="Facultatif. Les échéances des étapes se comptent à partir de ce jour."
        nativeInputProps={{
          name: "date",
          type: "date",
          value: saisie,
          onChange: (evenement) => setSaisie(evenement.target.value),
        }}
        state={etat?.erreur ? "error" : "default"}
        stateRelatedMessage={etat?.erreur}
      />
      <Button type="submit" priority="secondary" size="small" disabled={pending}>
        {pending ? "Enregistrement…" : "Enregistrer la date"}
      </Button>
    </form>
  );
}
