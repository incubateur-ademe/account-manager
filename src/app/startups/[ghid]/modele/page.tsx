import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Breadcrumb } from "@codegouvfr/react-dsfr/Breadcrumb";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ComplementsDesModelesLibres } from "@/app/modeles/ComplementsDesModelesLibres";
import { Editeur } from "@/app/modeles/Editeur";
import { EtapeDeclaree } from "@/app/modeles/EtapeDeclaree";
import {
  autorisationsDeLIncubateur,
  complementsDuProprietaire,
  etapesNeutralisees,
  MOMENTS,
  modelesDuProprietaire,
  responsablesEmployes,
} from "@/app/modeles/lecture";
import { MODELE } from "@/app/modeles/redaction";
import { CLE_INCUBATEUR, lireProprietaire } from "@/core/modele-plan";
import { prisma } from "@/lib/db";
import { etapesDeclareesPourLaStartup } from "@/lib/modele-plan";
import { requireOperateur } from "@/lib/session";

import { EnTeteDeStartup, SELECTION_EN_TETE } from "../EnTete";
import { etapesDejaDemandees } from "./doublons";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ ghid: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requireOperateur();

  const { ghid } = await params;
  const startup = await prisma.startup.findUnique({ where: { ghid }, select: { name: true } });

  return { title: `Modèle de ${startup ? startup.name : ghid}` };
}

function OuvrirLAutorisation() {
  return (
    <p className={fr.cx("fr-mb-0")}>
      <Link href="/modeles/incubateur">Ouvrir l'autorisation depuis le modèle de l'incubateur</Link>
    </p>
  );
}

export default async function ModeleDeStartupPage({ params }: Props) {
  await requireOperateur();

  const { ghid } = await params;

  // La clé de l'incubateur n'est pas un ghid : servie ici, cette page présenterait le
  // modèle qui s'applique à tout le monde comme celui d'une startup, et l'ouvrirait à
  // l'édition sous ce nom. Une clé de profil non plus. Leurs écrans sont sous `/modeles`.
  if (lireProprietaire(ghid).type !== "startup") {
    notFound();
  }

  const [startup, modeles, complements, incubateur, autorise, declarees, responsables] =
    await Promise.all([
      prisma.startup.findUnique({ where: { ghid }, select: SELECTION_EN_TETE }),
      modelesDuProprietaire(ghid),
      complementsDuProprietaire(ghid),
      modelesDuProprietaire(CLE_INCUBATEUR),
      autorisationsDeLIncubateur(),
      etapesDeclareesPourLaStartup(ghid),
      responsablesEmployes(),
    ]);

  const declare = [...modeles, ...complements].some(({ existe }) => existe);

  // Une startup inconnue qui ne porte aucun modèle n'a rien à éditer. Celle qui en
  // porte un garde sa page : c'est là qu'on répare un modèle posé sur un identifiant
  // qu'aucune collecte n'a rendu.
  if (!startup && !declare) {
    notFound();
  }

  const neutralisees = await etapesNeutralisees(autorise, ghid);
  const nom = startup?.name ?? ghid;

  // Les deux moments fermés se disent une fois, en tête. Répétée dans chaque section,
  // la même alerte occupait la moitié d'un écran qui ne déclare souvent rien.
  const toutFerme = MOMENTS.every(({ moment }) => !autorise[moment]);
  const toutesNeutralisees = neutralisees.ONBOARDING + neutralisees.OFFBOARDING;

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      {/* Un identifiant sans startup n'a pas de fiche où revenir : son fil d'Ariane
          remonte à la liste des modèles, seul écran qui le nomme. */}
      {startup ? (
        <>
          <Breadcrumb
            currentPageLabel={startup.name}
            homeLinkProps={{ href: "/" }}
            segments={[{ label: "Startups", linkProps: { href: "/startups" } }]}
          />
          <EnTeteDeStartup startup={startup} onglet="modele" />
        </>
      ) : (
        <>
          <Breadcrumb
            currentPageLabel={ghid}
            homeLinkProps={{ href: "/" }}
            segments={[{ label: "Modèles de plan", linkProps: { href: "/modeles" } }]}
          />
          <h1 className={fr.cx("fr-mb-1v")}>Le modèle de {ghid}</h1>
          <Alert
            as="h2"
            className={fr.cx("fr-mt-3w", "fr-mb-3w")}
            severity="warning"
            title="Cet identifiant ne correspond à aucune startup connue"
            description={MODELE.orphelins.seul}
          />
        </>
      )}

      <p className={fr.cx("fr-text--sm")}>{MODELE.ceQuUnPlanAjoute}</p>

      {toutFerme ? (
        <Alert
          as="h2"
          className={fr.cx("fr-mb-4w")}
          severity="warning"
          title="Le modèle de l'incubateur n'autorise pas les startups à compléter l'arrivée ni le départ"
          description={
            <>
              <p className={fr.cx("fr-mb-1w")}>
                {toutesNeutralisees === 0
                  ? "Aucune étape n'est déclarée ici, et aucune ne peut l'être tant que l'autorisation reste fermée."
                  : MODELE.neutralisees(toutesNeutralisees, "ici")}
              </p>
              <OuvrirLAutorisation />
            </>
          }
        />
      ) : null}

      {MOMENTS.map(({ moment, titre }) => {
        const modele = modeles.find((candidat) => candidat.moment === moment);
        const demandees = incubateur.find((candidat) => candidat.moment === moment)?.etapes ?? [];
        const dejaDemandees = etapesDejaDemandees(declarees[moment], ghid);

        return (
          <section key={moment} className={fr.cx("fr-mb-6w")}>
            <h2 className={fr.cx("fr-h4")}>{titre}</h2>

            {autorise[moment] || toutFerme ? null : (
              <Alert
                as="h3"
                className={fr.cx("fr-mb-3w")}
                severity="warning"
                title={`Le modèle ${moment === "ONBOARDING" ? "d'arrivée" : "de départ"} de l'incubateur n'autorise pas les startups à le compléter`}
                description={
                  <>
                    <p className={fr.cx("fr-mb-1w")}>
                      {neutralisees[moment] === 0
                        ? "Aucune étape n'est déclarée ici pour ce moment, et aucune ne peut l'être tant que l'autorisation reste fermée."
                        : MODELE.neutralisees(neutralisees[moment], "ici")}
                    </p>
                    <OuvrirLAutorisation />
                  </>
                }
              />
            )}

            <h3 className={fr.cx("fr-h6")}>Demandé par l'incubateur</h3>
            {demandees.length === 0 ? (
              <p>Aucune étape déclarée pour ce moment.</p>
            ) : (
              <ol className={fr.cx("fr-mb-2w")}>
                {demandees.map((etape) => (
                  <li key={etape.id} className={fr.cx("fr-mb-1w")}>
                    <EtapeDeclaree etape={etape} moment={moment} />
                    {etape.saisieIllisible ? (
                      <Alert
                        className={fr.cx("fr-my-1w")}
                        severity="warning"
                        small
                        description={MODELE.saisieIllisibleALIncubateur}
                      />
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
            <p className={fr.cx("fr-text--sm", "fr-mb-4w")}>
              <Link href="/modeles/incubateur">Modifier le modèle de l'incubateur</Link>
            </p>

            <h3 className={fr.cx("fr-h6")}>Propre à {nom}</h3>
            {dejaDemandees.map((etape) => (
              <Alert
                key={etape.titre}
                className={fr.cx("fr-mb-2w")}
                severity="warning"
                small
                description={MODELE.dejaDemandee(etape.titre, etape.sansControle)}
              />
            ))}
            <Editeur
              proprietaire={ghid}
              modele={moment}
              etapes={modele?.etapes ?? []}
              responsables={responsables}
            />
          </section>
        );
      })}

      <ComplementsDesModelesLibres
        proprietaire={ghid}
        complements={complements}
        responsables={responsables}
        soumisALAutorisation
      />
    </main>
  );
}
