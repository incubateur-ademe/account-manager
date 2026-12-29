import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Breadcrumb } from "@codegouvfr/react-dsfr/Breadcrumb";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { aChoisir, propositionsDuModele } from "@/app/modeles/propositions";
import { LIBELLE_DOSSIER } from "@/core/libelle-dossier";
import { profilsAAppliquer, REFUS_POLITIQUE_ILLISIBLE } from "@/lib/arrivee";
import { prisma } from "@/lib/db";
import { requireOperateur } from "@/lib/session";

import { ChoixDesAcces } from "./ChoixDesAcces";

export const dynamic = "force-dynamic";

const TITRE = "Accès à choisir";

export async function generateMetadata(): Promise<Metadata> {
  await requireOperateur();
  return { title: TITRE };
}

export default async function ChoixDesAccesPage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireOperateur();

  const [{ username }, recherche] = await Promise.all([params, searchParams]);
  const seul = (cle: string) => [recherche[cle] ?? ""].flat()[0] || null;
  const coches = [recherche["profil"] ?? []].flat().filter(Boolean);

  const [personne, modele] = await Promise.all([
    prisma.person.findUnique({
      where: { username: decodeURIComponent(username) },
      select: { id: true, username: true, fullname: true },
    }),
    prisma.planTemplate.findFirst({
      where: { id: seul("modele") ?? "", kind: "CUSTOM", extendsId: null },
      select: { id: true, label: true },
    }),
  ]);

  if (!personne || !modele?.label) {
    notFound();
  }

  const demande = { templateId: modele.id, quittee: seul("quittee"), rejointe: seul("rejointe") };
  const profils = profilsAAppliquer("CUSTOM", coches);
  const propositions =
    profils === null ? null : await propositionsDuModele(personne, demande, profils, new Date());
  const nom = personne.fullname;

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <Breadcrumb
        currentPageLabel={TITRE}
        homeLinkProps={{ href: "/" }}
        segments={[
          { label: "Personnes suivies", linkProps: { href: "/personnes" } },
          { label: nom, linkProps: { href: `/personnes/${personne.username}` } },
        ]}
      />
      <h1>{TITRE}</h1>
      <p>
        Modèle « {modele.label} », pour {nom}. {LIBELLE_DOSSIER.CUSTOM.ouvertureExplication}
      </p>
      {propositions === null ? (
        <Alert severity="error" small description={REFUS_POLITIQUE_ILLISIBLE} />
      ) : (
        <>
          {aChoisir(propositions) ? null : <p>Aucun accès à choisir.</p>}
          <ChoixDesAcces
            username={personne.username}
            demande={demande}
            profils={coches}
            scopes={propositions.scopes}
            accesDeProfil={propositions.accesDeProfil}
            retraits={propositions.retraits}
          />
        </>
      )}
    </main>
  );
}
