"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { Input } from "@codegouvfr/react-dsfr/Input";
import { useActionState, useState } from "react";

import { messageObligatoire } from "@/ui/validation";

import { creerUnModeleLibre, type EtatModele, supprimerUnModeleLibre } from "./actions";
import { MODELE } from "./redaction";

function Refus({ etat }: { etat: EtatModele | null }) {
  return etat?.erreur ? (
    <Alert className={fr.cx("fr-mt-2w")} severity="error" small description={etat.erreur} />
  ) : null;
}

export function CreationDeModeleLibre() {
  const [etat, formAction, pending] = useActionState<EtatModele | null, FormData>(
    creerUnModeleLibre,
    null,
  );
  const [nom, setNom] = useState("");

  return (
    <form action={formAction}>
      <Input
        label="Nom du nouveau modèle"
        hintText={MODELE.libres.nom}
        nativeInputProps={{
          name: "nom",
          required: true,
          value: nom,
          ...messageObligatoire("Donnez un nom à ce modèle.", (evenement) => {
            setNom(evenement.target.value);
          }),
        }}
      />
      <Button type="submit" priority="secondary" disabled={pending}>
        {pending ? "Création…" : "Créer le modèle"}
      </Button>
      <Refus etat={etat} />
    </form>
  );
}

export function SuppressionDeModeleLibre({ id, complements }: { id: string; complements: number }) {
  const [etat, formAction, pending] = useActionState<EtatModele | null, FormData>(
    supprimerUnModeleLibre,
    null,
  );
  const [confirme, setConfirme] = useState(false);

  if (!confirme) {
    return (
      <Button
        priority="tertiary"
        onClick={() => {
          setConfirme(true);
        }}
      >
        Supprimer ce modèle
      </Button>
    );
  }

  return (
    <form action={formAction}>
      <input type="hidden" name="modeleLibre" value={id} />
      <p>{MODELE.libres.suppression(complements)}</p>
      <Button type="submit" priority="secondary" disabled={pending}>
        {pending ? "Suppression…" : "Confirmer la suppression"}
      </Button>{" "}
      <Button
        type="button"
        priority="tertiary no outline"
        onClick={() => {
          setConfirme(false);
        }}
      >
        Garder
      </Button>
      <Refus etat={etat} />
    </form>
  );
}
