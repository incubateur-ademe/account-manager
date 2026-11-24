import { fr } from "@codegouvfr/react-dsfr";
import { Badge } from "@codegouvfr/react-dsfr/Badge";

import { estPhaseTerminale } from "@/core/appartenance";
import { LIBELLE_PHASE } from "@/core/libelle-startup";
import { policy } from "@/lib/policy";
import { dateFr } from "@/ui/dates";
import { OngletsLiens } from "@/ui/OngletsLiens";

/** Ce que l'en-tête lit d'une startup, pour que ses trois écrans demandent la même chose. */
export const SELECTION_EN_TETE = {
  ghid: true,
  name: true,
  currentPhase: true,
  phaseStart: true,
  vanishedAt: true,
} as const;

export interface StartupEnTete {
  ghid: string;
  name: string;
  currentPhase: string | null;
  phaseStart: Date | null;
  vanishedAt: Date | null;
}

export type OngletDeStartup = "membres" | "services" | "modele";

const ONGLETS: readonly { cle: OngletDeStartup; libelle: string; suffixe: string }[] = [
  { cle: "membres", libelle: "Membres", suffixe: "" },
  { cle: "services", libelle: "Services", suffixe: "/services" },
  { cle: "modele", libelle: "Modèle de plan", suffixe: "/modele" },
];

/**
 * Le haut commun aux trois écrans d'une startup : qui elle est, où elle en est, et ses
 * rubriques. Le fil d'Ariane reste dans chaque écran et s'arrête à la startup sur les
 * trois : la rubrique lue, ce sont les onglets qui la disent.
 */
export function EnTeteDeStartup({
  startup,
  onglet,
}: {
  startup: StartupEnTete;
  onglet: OngletDeStartup;
}) {
  const phase = startup.currentPhase;
  const terminale = estPhaseTerminale(phase, new Set(policy().startups.terminalPhases));
  const racine = `/startups/${encodeURIComponent(startup.ghid)}`;

  return (
    <>
      <h1 className={fr.cx("fr-mb-1v")}>{startup.name}</h1>
      {/* Sans l'identifiant : l'adresse le porte déjà, et sous le nom il se lisait comme
          le même mot écrit deux fois. */}
      <p className={fr.cx("fr-text--sm", "fr-mb-3w")}>
        {phase === null ? (
          <Badge as="span" severity="info" small noIcon>
            Phase inconnue
          </Badge>
        ) : (
          <Badge as="span" severity={terminale ? "error" : "success"} small noIcon>
            {LIBELLE_PHASE[phase] ?? phase}
          </Badge>
        )}
        {startup.phaseStart ? ` depuis le ${dateFr.format(startup.phaseStart)}` : null}
        {startup.vanishedAt ? (
          <>
            {" · "}
            <Badge as="span" severity="warning" small noIcon>
              Sortie de l'incubateur
            </Badge>
          </>
        ) : null}
      </p>

      <OngletsLiens
        titre={`Rubriques de ${startup.name}`}
        onglets={ONGLETS.map(({ cle, libelle, suffixe }) => ({
          libelle,
          href: `${racine}${suffixe}`,
          actif: cle === onglet,
        }))}
      />
    </>
  );
}
