"use client";

import { Button } from "@codegouvfr/react-dsfr/Button";
import { Input } from "@codegouvfr/react-dsfr/Input";
import { useActionState } from "react";
import { useFermetureApresSucces } from "@/ui/modale";
import { messageObligatoire } from "@/ui/validation";

import { cloreConstat, type EtatCloture } from "./actions";

export function ClotureConstat({
  dedupKey,
  onSucces,
}: {
  dedupKey: string;
  onSucces?: () => void;
}) {
  const [etat, formAction, pending] = useActionState<EtatCloture, FormData>(cloreConstat, null);

  useFermetureApresSucces(pending, etat?.erreur, onSucces);

  return (
    <form action={formAction}>
      <input type="hidden" name="dedupKey" value={dedupKey} />
      <Input
        label="Action effectuée"
        hintText="Restera au journal, avec votre nom."
        nativeInputProps={{
          name: "raison",
          required: true,
          placeholder: "Accès coupés le…",
          ...messageObligatoire("Indiquez l'action effectuée avant de clore."),
        }}
        state={etat ? "error" : "default"}
        stateRelatedMessage={etat?.erreur}
      />
      <Button type="submit" priority="secondary" size="small" disabled={pending}>
        {pending ? "Clôture…" : "Clore"}
      </Button>
    </form>
  );
}
