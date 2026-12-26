import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Badge } from "@codegouvfr/react-dsfr/Badge";
import { Stepper } from "@codegouvfr/react-dsfr/Stepper";
import { Table } from "@codegouvfr/react-dsfr/Table";
import { cx } from "@codegouvfr/react-dsfr/tools/cx";
import type { Metadata } from "next";
import Link from "next/link";

import { CONNECTEURS } from "@/connectors";
import { type Avancement, dureesDesReleves } from "@/core/avancement-collecte";
import { LIBELLE_ETAT_COLLECTE, LIBELLE_LECTURE_EN_COURS } from "@/core/lexique";
import { NOMMAGE } from "@/lib/acces";
import { lireAvancementDeCollecte } from "@/lib/avancement-collecte";
import { prisma } from "@/lib/db";
import { requireOperateur } from "@/lib/session";
import { lectureEnCours } from "@/lib/sync/releves-ouverts";
import { Absent } from "@/ui/Absent";
import { aUnePage } from "@/ui/connecteurs/registre";
import { BoutonCollecte } from "./BoutonCollecte";
import { blocagesDuMoment, PASSAGES_AFFICHES } from "./blocages";
import { GardeFouBloque } from "./GardeFouBloque";
import style from "./page.module.css";
import { SuiviDeCollecte } from "./SuiviDeCollecte";

export const metadata: Metadata = { title: "Collectes" };

/* Les systèmes dont la fiche existe, calculés une fois pour toutes les lignes. */
const aUneFiche = new Set(
  CONNECTEURS.filter(({ contract }) => aUnePage(contract)).map(({ contract }) => contract.key),
);

export const dynamic = "force-dynamic";

const dateFr = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Europe/Paris",
});

function duree(millisecondes: number | null | undefined): string {
  if (millisecondes === null || millisecondes === undefined) {
    return "en cours";
  }
  const secondes = Math.round(millisecondes / 1000);
  return secondes < 60 ? `${secondes} s` : `${Math.floor(secondes / 60)} min ${secondes % 60} s`;
}

function enumerer(noms: readonly string[], singulier: string, pluriel: string): string {
  return `${noms.length} ${noms.length > 1 ? pluriel : singulier} : ${noms.join(", ")}`;
}

function bilan(avancement: Extract<Avancement, { etat: "terminee" }>): string {
  const { lus, partiels, enEchec, nonLus } = avancement;
  const parties = [
    `${lus} système${lus > 1 ? "s" : ""} lu${lus > 1 ? "s" : ""}`,
    ...(partiels.length > 0 ? [`dont ${enumerer(partiels, "incomplet", "incomplets")}`] : []),
    ...(enEchec.length > 0 ? [enumerer(enEchec, "en échec", "en échec")] : []),
    ...(nonLus.length > 0 ? [enumerer(nonLus, "non lu", "non lus")] : []),
  ];
  return `${parties.join(", ")}.`;
}

function SuiviAffiche({ avancement }: { avancement: Avancement }) {
  switch (avancement.etat) {
    case "aucune":
      return null;
    case "en-cours":
      return (
        <div className={fr.cx("fr-mb-3w")}>
          <Stepper
            currentStep={avancement.rang}
            stepCount={avancement.total}
            title={avancement.titre}
            {...(avancement.suivant ? { nextTitle: avancement.suivant } : {})}
          />
          <p className={fr.cx("fr-text--sm")}>Démarrée le {dateFr.format(avancement.depuis)}.</p>
        </div>
      );
    case "terminee": {
      const reserve =
        avancement.echec || avancement.partiels.length > 0 || avancement.enEchec.length > 0;
      return (
        <Alert
          as="h2"
          severity={reserve ? "warning" : "success"}
          className={fr.cx("fr-mb-3w")}
          title={`Collecte terminée le ${dateFr.format(avancement.le)}`}
          description={bilan(avancement)}
        />
      );
    }
    case "interrompue":
      return (
        <Alert
          as="h2"
          severity="warning"
          className={fr.cx("fr-mb-3w")}
          title={`La collecte démarrée le ${dateFr.format(avancement.depuis)} ne s'est pas terminée`}
          description="Lancez-en une nouvelle."
        />
      );
  }
}

function messages(error: unknown): string[] {
  if (error && typeof error === "object" && "messages" in error) {
    const brut = (error as { messages: unknown }).messages;
    return Array.isArray(brut) ? brut.map(String) : [];
  }
  return [];
}

export default async function CollectesPage() {
  await requireOperateur();

  const maintenant = new Date();
  const [runs, blocages, avancement] = await Promise.all([
    prisma.syncRun.findMany({
      orderBy: { startedAt: "desc" },
      take: PASSAGES_AFFICHES,
      select: {
        id: true,
        provider: true,
        capability: true,
        startedAt: true,
        finishedAt: true,
        status: true,
        itemsSeen: true,
        error: true,
      },
    }),
    // Une lecture à part, système par système, et non un tri de ceux qu'on vient de
    // lire : c'est l'appel que refait l'action de sortie pour vérifier ce qu'on lui
    // poste, et les nombres qu'elle compare doivent venir du même endroit que ceux
    // qu'on affiche ici. Un garde-fou qui refuse toujours la même chose ne se lit pas
    // dans une ligne de journal parmi soixante, il se dit en tête d'écran.
    blocagesDuMoment(),
    lireAvancementDeCollecte(maintenant),
  ]);
  const enCours = avancement.etat === "en-cours";
  const durees = dureesDesReleves(runs);

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <h1>Collectes</h1>

      <p className={fr.cx("fr-text--sm")}>
        Une collecte lit les systèmes couverts et le référentiel des personnes, puis met à jour les
        constats. Elle ne modifie aucun accès. Elle est lancée chaque nuit.
      </p>

      {blocages.map((blocage) => (
        <GardeFouBloque
          key={`${blocage.provider}:${blocage.famille}`}
          blocage={blocage}
          systeme={NOMMAGE.systeme(blocage.provider)}
        />
      ))}

      <SuiviAffiche avancement={avancement} />
      <SuiviDeCollecte actif={enCours} />

      <div className={fr.cx("fr-mb-4w")}>
        <BoutonCollecte
          enCours={enCours}
          systemes={CONNECTEURS.map(({ contract }) => ({ cle: contract.key, nom: contract.label }))}
        />
      </div>

      {runs.length === 0 ? (
        <p>Aucune collecte n'a encore eu lieu.</p>
      ) : (
        <Table
          caption="Dernières collectes"
          headers={["Système", "Début", "Durée", "État", "Éléments", "Message"]}
          data={runs.map((run) => {
            const ouvert = lectureEnCours(run, maintenant);
            const etat = ouvert ? LIBELLE_LECTURE_EN_COURS : LIBELLE_ETAT_COLLECTE[run.status];
            return [
              /* Tous les systèmes n'ont pas de fiche : aUnePage en décide, et lier sans le demander
                 enverrait sur un refus. */
              aUneFiche.has(run.provider) ? (
                <Link key="s" href={`/systemes/${run.provider}`}>
                  <strong>{NOMMAGE.systeme(run.provider)}</strong>
                </Link>
              ) : (
                <strong key="s">{NOMMAGE.systeme(run.provider)}</strong>
              ),
              dateFr.format(run.startedAt),
              duree(durees.get(run.id)),
              <Badge key="e" severity={etat.severite} small noIcon>
                {etat.libelle}
              </Badge>,
              ouvert ? (
                <Absent key="n" mention="pas encore compté" />
              ) : run.status === "SKIPPED" ? (
                "sans objet"
              ) : (
                run.itemsSeen
              ),
              <span key="m" className={cx(fr.cx("fr-text--sm"), style["message"])}>
                {messages(run.error).join(" / ") || etat.explication}
              </span>,
            ];
          })}
        />
      )}
    </main>
  );
}
