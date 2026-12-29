import { fr } from "@codegouvfr/react-dsfr";
import { Badge } from "@codegouvfr/react-dsfr/Badge";
import { Table } from "@codegouvfr/react-dsfr/Table";
import type { Metadata } from "next";
import Link from "next/link";

import {
  dossierVivant,
  type EtatDossier,
  type EtatEtape,
  type EtatPlan,
  type EtatValidation,
  estSoldee,
} from "@/core/dossier";
import {
  attendSaConfirmation,
  LIBELLE_ETAT_DOSSIER,
  nomDuDossier,
  PLAN_A_CONFIRMER,
} from "@/core/libelle-dossier";
import { prisma } from "@/lib/db";
import { requireOperateur } from "@/lib/session";
import { dateLocale } from "@/ui/dates";

export const metadata: Metadata = { title: "Dossiers" };

export const dynamic = "force-dynamic";

const SEVERITE: Record<EtatDossier, "success" | "info" | "warning"> = {
  WATCH: "info",
  CANDIDATE: "warning",
  CONFIRMED: "warning",
  CANCELLED: "info",
  DONE: "success",
};

export default async function DossiersPage() {
  await requireOperateur();

  const dossiers = await prisma.accessCase.findMany({
    orderBy: { firstSignalAt: "desc" },
    take: 200,
    select: {
      id: true,
      kind: true,
      templateLabel: true,
      state: true,
      firstSignalAt: true,
      person: { select: { username: true, fullname: true } },
      plans: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { state: true, steps: { select: { state: true, validation: true } } },
      },
    },
  });

  const lignes = dossiers.map((dossier) => {
    const dernier = dossier.plans[0];
    const etapes = dernier?.steps ?? [];
    return {
      id: dossier.id,
      nom: nomDuDossier(dossier.kind, dossier.templateLabel),
      state: dossier.state,
      firstSignalAt: dossier.firstSignalAt,
      person: dossier.person,
      etapes: etapes.length,
      restantes: etapes.filter(
        (etape) =>
          !estSoldee({
            etat: etape.state as EtatEtape,
            validation: etape.validation as EtatValidation,
          }),
      ).length,
      vivant: dossierVivant(dossier.state),
      aConfirmer: attendSaConfirmation(
        dossier.state,
        dernier ? { etat: dernier.state as EtatPlan, etapes: etapes.length } : null,
      ),
    };
  });

  const ouverts = lignes.filter((ligne) => ligne.vivant);
  const soldes = lignes.filter((ligne) => !ligne.vivant);

  const tableau = (rangs: typeof lignes) => (
    <Table
      headers={["Personne", "Dossier", "État", "Ouvert le", "Étapes"]}
      data={rangs.map((ligne) => [
        <span key="p">
          <Link href={`/dossiers/${ligne.id}`}>{ligne.person.fullname}</Link>
          <br />
          <span className={fr.cx("fr-text--sm")}>{ligne.person.username}</span>
        </span>,
        ligne.nom,
        <span key="e">
          <Badge severity={SEVERITE[ligne.state]} small noIcon>
            {LIBELLE_ETAT_DOSSIER[ligne.state]}
          </Badge>
          {ligne.aConfirmer ? (
            <>
              <br />
              <span className={fr.cx("fr-text--sm")}>{PLAN_A_CONFIRMER}</span>
            </>
          ) : null}
        </span>,
        dateLocale.format(ligne.firstSignalAt),
        ligne.etapes === 0
          ? "aucune"
          : ligne.restantes === 0
            ? `${ligne.etapes}, toutes soldées`
            : `${ligne.restantes} en attente sur ${ligne.etapes}`,
      ])}
    />
  );

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <h1>Dossiers</h1>

      <p className={fr.cx("fr-text--lead")}>
        Un dossier s'ouvre depuis la fiche d'une personne, ou depuis le constat d'arrivée qui la
        désigne.
      </p>

      {ouverts.length === 0 ? (
        <p>Aucun dossier ouvert. Les actions en attente sont sur la fiche de chaque personne.</p>
      ) : (
        <>
          <h2 className={fr.cx("fr-h5")}>
            {ouverts.length} dossier{ouverts.length > 1 ? "s" : ""} ouvert
            {ouverts.length > 1 ? "s" : ""}
          </h2>
          {tableau(ouverts)}
        </>
      )}

      {soldes.length > 0 ? (
        <section className={fr.cx("fr-mt-6w")}>
          <h2 className={fr.cx("fr-h5")}>Dossiers clos ou annulés</h2>
          {tableau(soldes)}
        </section>
      ) : null}

      <p className={fr.cx("fr-text--sm", "fr-mt-4w")}>
        Deux cents dernières ouvertures au plus. Le journal, lui, garde tout sans limite de date.
      </p>
    </main>
  );
}
