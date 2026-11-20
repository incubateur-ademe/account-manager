"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { Select } from "@codegouvfr/react-dsfr/Select";
import { useActionState } from "react";

import { detacherRessource, type EtatRattachement, rattacherDesRessources } from "./actions";

function Erreur({ etat }: { etat: EtatRattachement }) {
  return etat ? (
    <p className={fr.cx("fr-error-text", "fr-mt-1v")} role="alert">
      {etat.erreur}
    </p>
  ) : null;
}

export function BoutonRattacher({
  ghid,
  resourceIds,
  libelle,
  principal = false,
}: {
  ghid: string;
  resourceIds: readonly string[];
  libelle: string;
  principal?: boolean;
}) {
  const [etat, action, pending] = useActionState<EtatRattachement, FormData>(
    rattacherDesRessources,
    null,
  );

  return (
    <form action={action}>
      <input type="hidden" name="ghid" value={ghid} />
      {resourceIds.map((id) => (
        <input key={id} type="hidden" name="resourceId" value={id} />
      ))}
      <Button
        type="submit"
        priority={principal ? "primary" : "secondary"}
        size={principal ? "medium" : "small"}
        disabled={pending}
      >
        {pending ? "Rattachement…" : libelle}
      </Button>
      <Erreur etat={etat} />
    </form>
  );
}

export interface GroupeDeRessources {
  systeme: string;
  ressources: readonly { id: string; libelle: string }[];
}

export function ChoisirUneRessource({
  ghid,
  groupes,
}: {
  ghid: string;
  groupes: readonly GroupeDeRessources[];
}) {
  const [etat, action, pending] = useActionState<EtatRattachement, FormData>(
    rattacherDesRessources,
    null,
  );

  return (
    <form action={action}>
      <input type="hidden" name="ghid" value={ghid} />
      {/* Sans option pré-sélectionnée : la première ressource de la liste n'a aucune
          raison d'être la bonne. */}
      <Select
        label="Une autre ressource"
        hint="Un contenant rattaché couvre aussi ses contenus"
        nativeSelectProps={{ name: "resourceId", required: true, defaultValue: "" }}
      >
        <option value="" disabled>
          Choisir une ressource
        </option>
        {groupes.map((groupe) => (
          <optgroup key={groupe.systeme} label={groupe.systeme}>
            {groupe.ressources.map((ressource) => (
              <option key={ressource.id} value={ressource.id}>
                {ressource.libelle}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>
      <Button type="submit" priority="secondary" disabled={pending}>
        {pending ? "Rattachement…" : "Rattacher cette ressource"}
      </Button>
      <Erreur etat={etat} />
    </form>
  );
}

export function BoutonDetacher({ rattachementId }: { rattachementId: string }) {
  const [etat, action, pending] = useActionState<EtatRattachement, FormData>(
    detacherRessource,
    null,
  );

  return (
    <form action={action}>
      <input type="hidden" name="rattachementId" value={rattachementId} />
      <Button type="submit" priority="tertiary" size="small" disabled={pending}>
        {pending ? "Détachement…" : "Détacher"}
      </Button>
      <Erreur etat={etat} />
    </form>
  );
}
