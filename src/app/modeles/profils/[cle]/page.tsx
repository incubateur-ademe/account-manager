import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Breadcrumb } from "@codegouvfr/react-dsfr/Breadcrumb";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { proprietaireDeProfil } from "@/core/modele-plan";
import { requireOperateur } from "@/lib/session";

import { ComplementsDesModelesLibres } from "../../ComplementsDesModelesLibres";
import { Editeur } from "../../Editeur";
import {
  complementsDuProprietaire,
  MOMENTS,
  modelesDuProprietaire,
  profilsDeclares,
  responsablesEmployes,
} from "../../lecture";
import { MODELE } from "../../redaction";

export const dynamic = "force-dynamic";

interface Proprietes {
  params: Promise<{ cle: string }>;
}

/** Next rend le segment encodé, et une clé de profil est une chaîne libre de la politique. */
function cleDemandee(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    notFound();
  }
}

export async function generateMetadata({ params }: Proprietes): Promise<Metadata> {
  await requireOperateur();

  const cle = cleDemandee((await params).cle);
  const profil = profilsDeclares()?.find((candidat) => candidat.cle === cle);

  return { title: `Modèle du profil ${profil?.libelle ?? cle}` };
}

export default async function ModeleDUnProfilPage({ params }: Proprietes) {
  await requireOperateur();

  const cle = cleDemandee((await params).cle);
  const proprietaire = proprietaireDeProfil(cle);
  const declares = profilsDeclares();
  const profil = declares?.find((candidat) => candidat.cle === cle);

  const [modeles, complements, responsables] = await Promise.all([
    modelesDuProprietaire(proprietaire),
    complementsDuProprietaire(proprietaire),
    responsablesEmployes(),
  ]);

  if (!profil && ![...modeles, ...complements].some(({ etapes }) => etapes.length > 0)) {
    // Un modèle vidé reste en base : retirer la dernière étape d'un profil détaché réaffiche
    // cette page, et un 404 ferait passer le retrait pour un échec.
    if ([...modeles, ...complements].some(({ existe }) => existe)) {
      redirect("/modeles");
    }
    notFound();
  }

  const nom = profil?.libelle ?? cle;

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <Breadcrumb
        currentPageLabel={nom}
        homeLinkProps={{ href: "/" }}
        segments={[{ label: "Modèles de plan", linkProps: { href: "/modeles" } }]}
      />

      <h1>Le modèle du profil « {nom} »</h1>

      {profil ? (
        <p className={fr.cx("fr-text--lead")}>
          {profil.base ? MODELE.profils.porteeDeLaBase : MODELE.profils.portee}
        </p>
      ) : null}

      {declares !== null && !profil ? (
        <Alert
          as="h2"
          className={fr.cx("fr-mb-4w")}
          severity="warning"
          title="Profil absent de la politique"
          description={MODELE.profils.detache}
        />
      ) : null}

      <p className={fr.cx("fr-text--sm")}>{MODELE.effetSurLesPlans}</p>

      {MOMENTS.map(({ moment, titre, quoi }) => (
        <section key={moment} className={fr.cx("fr-mt-6w")}>
          <h2 className={fr.cx("fr-h4")}>{titre}</h2>
          <p>{quoi}</p>

          <Editeur
            proprietaire={proprietaire}
            modele={moment}
            etapes={modeles.find((modele) => modele.moment === moment)?.etapes ?? []}
            responsables={responsables}
          />
        </section>
      ))}

      <ComplementsDesModelesLibres
        proprietaire={proprietaire}
        complements={complements}
        responsables={responsables}
      />
    </main>
  );
}
