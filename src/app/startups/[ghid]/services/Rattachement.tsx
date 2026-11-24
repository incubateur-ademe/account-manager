"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { Input } from "@codegouvfr/react-dsfr/Input";
import { Select } from "@codegouvfr/react-dsfr/Select";
import { useActionState, useState } from "react";

import { filtrerLesRessources, type GroupeDeRessources } from "@/core/services-startup";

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
  const [systeme, setSysteme] = useState("");
  const [recherche, setRecherche] = useState("");
  const [choisie, setChoisie] = useState("");

  const visibles = filtrerLesRessources(groupes, { systeme, recherche });
  // Une ressource que le filtre vient de masquer ne reste pas choisie en silence : le
  // bouton rattacherait sinon ce que la liste ne montre plus.
  const choix = visibles.some(({ ressources }) => ressources.some(({ id }) => id === choisie))
    ? choisie
    : "";

  return (
    <form action={action}>
      <input type="hidden" name="ghid" value={ghid} />
      <Select
        label="Système"
        nativeSelectProps={{
          value: systeme,
          onChange: (evenement) => setSysteme(evenement.target.value),
        }}
      >
        <option value="">Tous les systèmes</option>
        {groupes.map((groupe) => (
          <option key={groupe.systeme} value={groupe.systeme}>
            {groupe.systeme}
          </option>
        ))}
      </Select>
      <Input
        label="Nom de la ressource"
        nativeInputProps={{
          type: "search",
          value: recherche,
          onChange: (evenement) => setRecherche(evenement.target.value),
        }}
      />
      {/* Sans option pré-sélectionnée : la première ressource de la liste n'a aucune
          raison d'être la bonne. */}
      <Select
        label="Autre ressource"
        nativeSelectProps={{
          name: "resourceId",
          required: true,
          value: choix,
          onChange: (evenement) => setChoisie(evenement.target.value),
        }}
      >
        <option value="" disabled>
          {visibles.length === 0 ? "Aucune ressource ne correspond" : "Choisir une ressource"}
        </option>
        {visibles.map((groupe) => (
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
