"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { Checkbox } from "@codegouvfr/react-dsfr/Checkbox";
import { Input } from "@codegouvfr/react-dsfr/Input";
import { RadioButtons } from "@codegouvfr/react-dsfr/RadioButtons";
import { Select } from "@codegouvfr/react-dsfr/Select";
import Link from "next/link";
import { useActionState, useState } from "react";

import { REVUE_PAR_DEFAUT } from "@/core/compte-de-service";
import type { SuggestionRattachement } from "@/core/suggestion-rattachement";
import { ChampAvecListe, type Suggestion } from "@/ui/ChampAvecListe";

import type { LigneCompteIsole } from "./FileDesComptesIsoles";
import {
  confirmerPropositionsEnLot,
  declarerMachinesEnLot,
  type EtatLotDeComptes,
  type ResumeDuLotDeComptes,
  rattacherEnLot,
} from "./lot";
import { LOT_ISOLES } from "./redaction-lot";

type Geste = "confirmer" | "rattacher" | "declarer";

const GESTES: readonly Geste[] = ["confirmer", "rattacher", "declarer"];

/**
 * Deux propositions fortes sont deux personnes également plausibles : en retenir une
 * reviendrait à trancher à la place de l'opérateur.
 */
export function propositionUnique(ligne: LigneCompteIsole): SuggestionRattachement | null {
  const fortes = ligne.propositions.filter((proposition) => proposition.niveau === "forte");
  return fortes.length === 1 ? (fortes[0] ?? null) : null;
}

const concernes: Record<Geste, (ligne: LigneCompteIsole) => boolean> = {
  confirmer: (ligne) => propositionUnique(ligne) !== null,
  rattacher: () => true,
  declarer: (ligne) => ligne.machine !== null,
};

function Recapitulatif({ resume }: { resume: ResumeDuLotDeComptes }) {
  return (
    <Alert
      as="h2"
      className={fr.cx("fr-mb-3w")}
      severity={resume.echecs.length > 0 ? "warning" : "success"}
      title={LOT_ISOLES.recapitulatif(resume.traites, resume.total)}
      description={
        <>
          {resume.echecs.length > 0 ? (
            <ul className={fr.cx("fr-mb-1w")}>
              {resume.echecs.map((echec) => (
                <li key={echec.id}>
                  {echec.nom} : {echec.detail}
                </li>
              ))}
            </ul>
          ) : null}
          <Link
            className={fr.cx("fr-link")}
            href={`/journal?execution=${encodeURIComponent(resume.lot)}`}
          >
            {LOT_ISOLES.journal}
          </Link>
        </>
      }
    />
  );
}

export function TraitementEnLot({
  nombre,
  systemes,
  systeme,
  onSysteme,
  selection,
  cibles,
  onToutCocher,
  onToutDecocher,
}: {
  nombre: number;
  systemes: readonly string[];
  systeme: string;
  onSysteme: (systeme: string) => void;
  selection: readonly LigneCompteIsole[];
  cibles: readonly Suggestion[];
  onToutCocher: () => void;
  onToutDecocher: () => void;
}) {
  const [confirme, confirmer, enConfirmation] = useActionState<EtatLotDeComptes, FormData>(
    confirmerPropositionsEnLot,
    null,
  );
  const [rattache, rattacher, enRattachement] = useActionState<EtatLotDeComptes, FormData>(
    rattacherEnLot,
    null,
  );
  const [declare, declarer, enDeclaration] = useActionState<EtatLotDeComptes, FormData>(
    declarerMachinesEnLot,
    null,
  );
  const pending = enConfirmation || enRattachement || enDeclaration;

  const [geste, setGeste] = useState<Geste | null>(null);
  const [cible, setCible] = useState("");
  const [usage, setUsage] = useState("");
  const [proprietaire, setProprietaire] = useState<string | null>(null);
  const [revue, setRevue] = useState(String(REVUE_PAR_DEFAUT));

  const retenus = geste === null ? [] : selection.filter(concernes[geste]);
  const ecartes = selection.length - retenus.length;

  // Une confirmation donnée pour un détenteur et une sélection ne vaut pour aucun autre :
  // la question et le refus disparaissent dès que l'un des deux change.
  const saisie = JSON.stringify([geste, cible, retenus.map((ligne) => ligne.id)]);
  const [soumis, setSoumis] = useState<{ geste: Geste; saisie: string } | null>(null);
  const etat =
    soumis === null
      ? null
      : { confirmer: confirme, rattacher: rattache, declarer: declare }[soumis.geste];
  const refus =
    !pending && etat !== null && "erreur" in etat && soumis?.saisie === saisie ? etat : null;

  return (
    <section className={fr.cx("fr-mb-4w")}>
      {/* Hors de la condition qui suit : le lot qui vide la file doit encore rendre compte. */}
      {!pending && etat !== null && "lot" in etat ? <Recapitulatif resume={etat} /> : null}
      <div role="status">
        {pending ? <p className={fr.cx("fr-text--sm")}>{LOT_ISOLES.traitement}</p> : null}
      </div>

      {nombre === 0 ? null : (
        <>
          <p className={fr.cx("fr-text--sm")}>{LOT_ISOLES.enFile(nombre)}</p>
          <h2 className={fr.cx("fr-h5")}>{LOT_ISOLES.titre}</h2>

          <Select
            label={LOT_ISOLES.filtre}
            nativeSelectProps={{
              value: systeme,
              onChange: (event) => {
                onSysteme(event.target.value);
              },
            }}
          >
            <option value="">{LOT_ISOLES.tousLesSystemes}</option>
            {systemes.map((nom) => (
              <option key={nom} value={nom}>
                {nom}
              </option>
            ))}
          </Select>

          <ul className={fr.cx("fr-btns-group", "fr-btns-group--inline", "fr-btns-group--sm")}>
            <li>
              <Button type="button" priority="tertiary" onClick={onToutCocher}>
                {LOT_ISOLES.toutCocher}
              </Button>
            </li>
            <li>
              <Button type="button" priority="tertiary" onClick={onToutDecocher}>
                {LOT_ISOLES.toutDecocher}
              </Button>
            </li>
          </ul>

          <p className={fr.cx("fr-text--sm")} aria-live="polite">
            {selection.length === 0 ? LOT_ISOLES.consigne : LOT_ISOLES.selection(selection.length)}
          </p>
        </>
      )}

      {selection.length === 0 ? null : (
        <>
          {/* Hors du formulaire : React le remet à zéro après chaque envoi, et un bouton
              radio y perdrait sa coche pendant que l'état garde le geste choisi. */}
          <RadioButtons
            legend={LOT_ISOLES.geste}
            options={GESTES.map((choix) => ({
              label: LOT_ISOLES[choix].libelle,
              hintText: LOT_ISOLES[choix].aide,
              nativeInputProps: {
                value: choix,
                checked: geste === choix,
                onChange: () => {
                  setGeste(choix);
                },
              },
            }))}
          />

          {geste === null ? null : (
            <form action={{ confirmer, rattacher, declarer }[geste]}>
              {retenus.map((ligne) => (
                <input key={ligne.id} type="hidden" name="id" value={ligne.id} />
              ))}

              {geste === "confirmer"
                ? retenus.map((ligne) => (
                    <input
                      key={ligne.id}
                      type="hidden"
                      name={`cible-${ligne.id}`}
                      value={propositionUnique(ligne)?.id ?? ""}
                    />
                  ))
                : null}

              {geste === "rattacher" ? (
                <ChampAvecListe
                  nom="cible"
                  label={LOT_ISOLES.rattacher.champ}
                  hintText={LOT_ISOLES.rattacher.champAide}
                  suggestions={cibles}
                  requis
                  valeur={cible}
                  onValeur={setCible}
                />
              ) : null}

              {geste === "declarer" ? (
                <>
                  <Input
                    label={LOT_ISOLES.declarer.usage}
                    hintText={LOT_ISOLES.declarer.usageAide}
                    nativeInputProps={{
                      name: "purpose",
                      required: true,
                      value: usage,
                      onChange: (event) => {
                        setUsage(event.target.value);
                      },
                    }}
                  />
                  <Input
                    label={LOT_ISOLES.declarer.proprietaire}
                    hintText={LOT_ISOLES.declarer.proprietaireAide}
                    nativeInputProps={{
                      name: "ownerUsername",
                      required: true,
                      value: proprietaire ?? retenus[0]?.machine?.ownerUsername ?? "",
                      onChange: (event) => {
                        setProprietaire(event.target.value);
                      },
                    }}
                  />
                  <Input
                    label={LOT_ISOLES.declarer.revue}
                    hintText={LOT_ISOLES.declarer.revueAide}
                    nativeInputProps={{
                      name: "reviewEveryDays",
                      type: "number",
                      min: 1,
                      required: true,
                      value: revue,
                      onChange: (event) => {
                        setRevue(event.target.value);
                      },
                    }}
                  />
                </>
              ) : null}

              {ecartes > 0 && geste !== "rattacher" ? (
                <p className={fr.cx("fr-text--sm")}>{LOT_ISOLES[geste].ecartes(ecartes)}</p>
              ) : null}

              {refus !== null && "erreur" in refus ? (
                <p className={fr.cx("fr-error-text", "fr-mb-2w")} role="alert">
                  {refus.erreur}
                </p>
              ) : null}
              {refus !== null && "confirmationRequise" in refus ? (
                <Checkbox
                  options={[
                    {
                      label: LOT_ISOLES.confirmation,
                      nativeInputProps: { name: "confirme", value: "oui", required: true },
                    },
                  ]}
                />
              ) : null}

              {retenus.length === 0 ? null : (
                <Button
                  type="submit"
                  priority="primary"
                  disabled={pending}
                  onClick={() => {
                    setSoumis({ geste, saisie });
                  }}
                >
                  {pending
                    ? LOT_ISOLES[soumis?.geste ?? geste].enCours
                    : LOT_ISOLES[geste].bouton(retenus.length)}
                </Button>
              )}
            </form>
          )}
        </>
      )}
    </section>
  );
}
