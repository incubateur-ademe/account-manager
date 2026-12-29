import { fr } from "@codegouvfr/react-dsfr";
import { Breadcrumb } from "@codegouvfr/react-dsfr/Breadcrumb";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { CLE_INCUBATEUR, cheminDuModele, lireProprietaire } from "@/core/modele-plan";
import { prisma } from "@/lib/db";
import { requireOperateur } from "@/lib/session";

import { BasculeAutorisation, Editeur } from "../../Editeur";
import { modeleLibre, profilsDeclares, responsablesEmployes } from "../../lecture";
import { SuppressionDeModeleLibre } from "../../ModeleLibre";
import { MODELE } from "../../redaction";
import { systemesOfferts } from "../../systemes";

export const dynamic = "force-dynamic";

interface Proprietes {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: Proprietes): Promise<Metadata> {
  await requireOperateur();

  const modele = await modeleLibre((await params).id);
  return { title: modele ? `Modèle ${modele.nom}` : "Modèle supprimé" };
}

export default async function ModeleLibrePage({ params }: Proprietes) {
  await requireOperateur();

  const [modele, responsables] = await Promise.all([
    modeleLibre((await params).id),
    responsablesEmployes(),
  ]);

  if (!modele) {
    notFound();
  }

  const startups = await prisma.startup.findMany({
    where: { ghid: { in: modele.complements.map(({ proprietaire }) => proprietaire) } },
    select: { ghid: true, name: true },
  });
  const profils = profilsDeclares() ?? [];

  const nomDe = (proprietaire: string): string => {
    const lu = lireProprietaire(proprietaire);
    return lu.type === "profil"
      ? `Profil ${profils.find(({ cle }) => cle === lu.cle)?.libelle ?? lu.cle}`
      : (startups.find(({ ghid }) => ghid === proprietaire)?.name ?? proprietaire);
  };

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <Breadcrumb
        currentPageLabel={modele.nom}
        homeLinkProps={{ href: "/" }}
        segments={[{ label: "Modèles de plan", linkProps: { href: "/modeles" } }]}
      />

      <h1>{modele.nom}</h1>

      <p className={fr.cx("fr-text--sm")}>{MODELE.effetSurLesPlans}</p>

      <BasculeAutorisation
        modele={{ libre: modele.id }}
        autorise={modele.startupsPeuventCompleter}
        neutralisees={modele.neutralisees}
      />

      <section className={fr.cx("fr-mt-4w")}>
        <h2 className={fr.cx("fr-h4")}>Étapes de l'incubateur</h2>
        <Editeur
          proprietaire={CLE_INCUBATEUR}
          modele={{ libre: modele.id }}
          etapes={modele.etapes}
          responsables={responsables}
          systemes={systemesOfferts()}
        />
      </section>

      {modele.complements.length > 0 ? (
        <section className={fr.cx("fr-mt-6w")}>
          <h2 className={fr.cx("fr-h4")}>Compléments</h2>
          <ul>
            {modele.complements.map(({ proprietaire, etapes }) => (
              <li key={proprietaire}>
                <Link href={cheminDuModele(proprietaire)}>{nomDe(proprietaire)}</Link>,{" "}
                {`${etapes} étape${etapes > 1 ? "s" : ""}`}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className={fr.cx("fr-mt-6w")}>
        <h2 className={fr.cx("fr-h4")}>Suppression</h2>
        <SuppressionDeModeleLibre id={modele.id} complements={modele.complements.length} />
      </section>
    </main>
  );
}
