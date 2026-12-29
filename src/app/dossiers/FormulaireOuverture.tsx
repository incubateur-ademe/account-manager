"use client";

import { fr } from "@codegouvfr/react-dsfr";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { Checkbox } from "@codegouvfr/react-dsfr/Checkbox";
import { Input } from "@codegouvfr/react-dsfr/Input";
import { useActionState, useState } from "react";
import { LIBELLE_DOSSIER } from "@/core/libelle-dossier";
import { useListesApresEnvoi } from "@/ui/formulaire";
import type { ChoixDeProfils, ProfilOffert } from "@/ui/profils";

import { type EtatDossier, ouvrirArrivee, ouvrirDepart } from "./actions";

const OUVERTURE = {
  ONBOARDING: ouvrirArrivee,
  OFFBOARDING: ouvrirDepart,
} as const;

type ProprietesDOuverture = { username: string; profils: ChoixDeProfils } & (
  | { sens: "ONBOARDING" }
  | {
      sens: "OFFBOARDING";
      /** Les profils de la dernière arrivée close, y compris ceux que la politique ne déclare plus. */
      repris: readonly string[];
    }
);

interface CaseDeProfil {
  cle: string;
  libelle: string;
  precision?: string;
}

const NON_DECLARE = "Ce profil n'est plus déclaré dans le fichier de politique.";

function casesALArrivee(profils: ChoixDeProfils): CaseDeProfil[] {
  return profils.etat === "lus"
    ? profils.offerts.map(({ cle, libelle }) => ({ cle, libelle }))
    : [];
}

/**
 * Hors d'une arrivée, un profil n'apporte que des étapes : celui dont un accès ne
 * s'applique pas se coche donc quand même, et le profil de base se choisit comme les autres.
 */
export function casesDesEtapes(
  profils: ChoixDeProfils,
  repris: readonly string[] = [],
): CaseDeProfil[] {
  const declares =
    profils.etat === "lus"
      ? [...(profils.base ? [profils.base] : []), ...profils.offerts, ...profils.refuses]
      : [];
  const connus = new Set(declares.map(({ cle }) => cle));

  return [
    ...declares.map(({ cle, libelle }) => ({ cle, libelle })),
    ...repris
      .filter((cle) => !connus.has(cle))
      .map((cle) => ({
        cle,
        libelle: cle,
        ...(profils.etat === "lus" ? { precision: NON_DECLARE } : {}),
      })),
  ];
}

function AccesOuverts({ profils }: { profils: readonly ProfilOffert[] }) {
  return profils.map((profil) =>
    profil.ouvre.length === 0 ? null : (
      <div key={profil.cle}>
        <p className={fr.cx("fr-text--sm", "fr-mb-1v")}>Accès du profil « {profil.libelle} »</p>
        <ul className={fr.cx("fr-text--sm", "fr-mb-1w")}>
          {profil.ouvre.map((acces) => (
            <li key={`${acces.systeme}:${acces.scope}`}>
              {acces.systeme} : <code>{acces.scope}</code>, {acces.echeance}.
            </li>
          ))}
        </ul>
      </div>
    ),
  );
}

function ProfilsRefuses({ profils }: { profils: readonly ProfilOffert[] }) {
  return (
    <ul className={fr.cx("fr-text--sm", "fr-mb-1w")}>
      {profils.map((profil) => (
        <li key={profil.cle}>
          {profil.libelle} (<code>{profil.cle}</code>) : {profil.refus.join(" ")}
        </li>
      ))}
    </ul>
  );
}

/** Ce que la politique apporte à une arrivée, en plus des cases : un départ n'en ouvre aucun accès. */
function EffetsDesProfils({
  profils,
  choisis,
}: {
  profils: ChoixDeProfils;
  choisis: readonly string[];
}) {
  if (profils.etat === "illisible") {
    return (
      <p className={fr.cx("fr-text--sm")}>
        Le fichier de politique n'a pas pu être lu. Aucune arrivée ne peut s'ouvrir. Corrigez-le,
        puis rechargez la page.
      </p>
    );
  }

  const { base, offerts, refuses } = profils;
  const baseRefusee = base !== null && base.refus.length > 0;
  const appliques = [
    ...(base && !baseRefusee ? [base] : []),
    ...offerts.filter(({ cle }) => choisis.includes(cle)),
  ];

  return (
    <>
      {base && !baseRefusee ? (
        <p className={fr.cx("fr-text--sm", "fr-mb-1w")}>
          Le profil « {base.libelle} » s'applique à toute arrivée.
        </p>
      ) : null}
      {base && baseRefusee ? (
        <>
          <p className={fr.cx("fr-text--sm", "fr-mb-1v")}>
            Aucune arrivée ne peut s'ouvrir. Corrigez le profil de base dans le fichier de
            politique, puis redémarrez le serveur.
          </p>
          <ProfilsRefuses profils={[base]} />
        </>
      ) : null}
      {base === null && offerts.length === 0 ? (
        <p className={fr.cx("fr-text--sm")}>
          Aucun profil applicable. Le plan ne contiendra que les étapes des modèles.
        </p>
      ) : null}

      <AccesOuverts profils={appliques} />

      {refuses.length > 0 ? (
        <>
          <p className={fr.cx("fr-text--sm", "fr-mb-1v")}>
            Ces profils sont déclarés mais ne s'appliquent pas en l'état :
          </p>
          <ProfilsRefuses profils={refuses} />
        </>
      ) : null}

      <p className={fr.cx("fr-text--sm")}>
        Un profil modifié n'apparaît qu'après redémarrage du serveur.
      </p>
    </>
  );
}

/** `useListesApresEnvoi` porte la raison du remontage : un refus décocherait tout sans le dire. */
export function CasesDeProfils({
  cases,
  legende,
  aide,
  choisis,
  onChoix,
  pending,
}: {
  cases: readonly CaseDeProfil[];
  legende: string;
  aide: string;
  choisis: readonly string[];
  onChoix: (choisis: readonly string[]) => void;
  pending: boolean;
}) {
  const envoi = useListesApresEnvoi(pending);

  if (cases.length === 0) {
    return null;
  }

  return (
    <Checkbox
      key={`profils-${envoi}`}
      small
      legend={legende}
      hintText={aide}
      options={cases.map(({ cle, libelle, precision }) => ({
        label: libelle,
        ...(precision ? { hintText: precision } : {}),
        nativeInputProps: {
          name: "profil",
          value: cle,
          checked: choisis.includes(cle),
          onChange: (evenement) => {
            const { checked } = evenement.currentTarget;
            onChoix(checked ? [...choisis, cle] : choisis.filter((choisi) => choisi !== cle));
          },
        },
      }))}
    />
  );
}

function ChoixDesProfils({
  proprietes,
  pending,
}: {
  proprietes: ProprietesDOuverture;
  pending: boolean;
}) {
  const [choisis, setChoisis] = useState<readonly string[]>(
    proprietes.sens === "OFFBOARDING" ? proprietes.repris : [],
  );
  const arrivee = proprietes.sens === "ONBOARDING";
  const reprise = proprietes.sens === "OFFBOARDING" && proprietes.repris.length > 0;

  return (
    <>
      <CasesDeProfils
        cases={
          proprietes.sens === "ONBOARDING"
            ? casesALArrivee(proprietes.profils)
            : casesDesEtapes(proprietes.profils, proprietes.repris)
        }
        legende={arrivee ? "Profils complémentaires" : "Profils"}
        aide={
          arrivee
            ? "Facultatif. Chaque profil coché ajoute ses accès et ses étapes."
            : `Facultatif. Chaque profil coché ajoute ses étapes de départ.${reprise ? " Les profils de la dernière arrivée close sont déjà cochés." : ""}`
        }
        choisis={choisis}
        onChoix={setChoisis}
        pending={pending}
      />
      {arrivee ? <EffetsDesProfils profils={proprietes.profils} choisis={choisis} /> : null}
    </>
  );
}

/**
 * Ce que contient la modale d'ouverture, quel que soit l'écran qui l'ouvre.
 *
 * La fiche l'ouvre, la file des constats aussi : deux formulaires jumeaux finiraient
 * par ne plus dire la même chose de ce que le geste engage, et c'est précisément la
 * phrase « rien n'est exécuté » qu'on ne peut pas laisser diverger.
 *
 * Les profils arrivent par propriété : la politique vit dans un fichier, qu'un composant
 * client ne peut pas lire. Le type les exige dans les deux sens, et les profils à
 * reprendre avec un départ : leur absence ouvrirait sans un mot un dossier incomplet.
 */
export function FormulaireOuverture(proprietes: ProprietesDOuverture) {
  const { username, sens } = proprietes;
  const [etat, formAction, pending] = useActionState<EtatDossier | null, FormData>(
    OUVERTURE[sens],
    null,
  );
  const mots = LIBELLE_DOSSIER[sens];
  const [date, setDate] = useState("");

  return (
    <>
      <p className={fr.cx("fr-text--sm")}>{mots.ouvertureExplication}</p>
      <p className={fr.cx("fr-text--sm")}>
        L'ouverture est journalisée à votre nom. Un dossier du même type déjà ouvert s'affichera à
        la place.
      </p>

      <form action={formAction}>
        <input type="hidden" name="username" value={username} />
        {sens === "ONBOARDING" ? (
          <Input
            label="Date d'arrivée"
            hintText="Facultatif. Les échéances se comptent à partir de ce jour."
            nativeInputProps={{
              name: "date",
              type: "date",
              value: date,
              onChange: (evenement) => setDate(evenement.target.value),
            }}
          />
        ) : null}
        <ChoixDesProfils proprietes={proprietes} pending={pending} />
        <Button type="submit" priority="primary" disabled={pending}>
          {pending ? "Calcul du plan…" : "Ouvrir le dossier"}
        </Button>
        {etat?.erreur ? (
          // Le refus de construction énumère un accès de profil par ligne : replié en
          // un seul paragraphe, il devient la bouillie qu'on cesse de lire, alors que
          // c'est exactement la liste qu'il faut corriger.
          <p
            className={fr.cx("fr-error-text", "fr-mt-1v")}
            style={{ whiteSpace: "pre-line" }}
            role="alert"
          >
            {etat.erreur}
          </p>
        ) : null}
      </form>
    </>
  );
}
