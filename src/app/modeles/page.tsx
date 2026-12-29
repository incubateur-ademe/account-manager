import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Badge } from "@codegouvfr/react-dsfr/Badge";
import { Table } from "@codegouvfr/react-dsfr/Table";
import type { Metadata } from "next";
import Link from "next/link";

import {
  CLE_INCUBATEUR,
  cheminDuModele,
  cheminDuModeleLibre,
  lireProprietaire,
  proprietaireDeProfil,
} from "@/core/modele-plan";
import { prisma } from "@/lib/db";
import type { MomentSysteme } from "@/lib/modele-plan";
import { requireOperateur } from "@/lib/session";

import {
  departSansSecondRegard,
  etapesAAutomatiser,
  MOMENTS,
  modelesLibres,
  profilsDeclares,
} from "./lecture";
import { CreationDeModeleLibre } from "./ModeleLibre";
import { MODELE } from "./redaction";

export const metadata: Metadata = { title: "Modèles de plan" };

export const dynamic = "force-dynamic";

type Comptes = Record<MomentSysteme, number> & { complements: number };

const AUCUNE: Comptes = { ONBOARDING: 0, OFFBOARDING: 0, complements: 0 };

function etapes(comptes: Comptes, moment: MomentSysteme): string {
  const nombre = comptes[moment];
  return nombre === 0 ? "aucune étape" : `${nombre} étape${nombre > 1 ? "s" : ""}`;
}

function repartition(comptes: Comptes): string {
  const { complements } = comptes;
  return (
    `${etapes(comptes, "ONBOARDING")} à l'arrivée, ${etapes(comptes, "OFFBOARDING")} au départ` +
    (complements === 0
      ? ""
      : `, ${complements} étape${complements > 1 ? "s" : ""} dans des modèles libres`)
  );
}

export default async function ModelesPage() {
  await requireOperateur();

  const [modeles, startups, sansSecondRegard, aAutomatiser, libres] = await Promise.all([
    prisma.planTemplate.findMany({
      select: {
        ownerKey: true,
        kind: true,
        startupsMayExtend: true,
        _count: { select: { steps: true } },
      },
    }),
    prisma.startup.findMany({
      orderBy: { name: "asc" },
      select: { ghid: true, name: true, vanishedAt: true },
    }),
    departSansSecondRegard(),
    etapesAAutomatiser(),
    modelesLibres(),
  ]);

  const parProprietaire = new Map<string, Comptes>();
  for (const modele of modeles) {
    const comptes = parProprietaire.get(modele.ownerKey) ?? { ...AUCUNE };
    if (modele.kind === "CUSTOM") {
      comptes.complements += modele._count.steps;
    } else {
      comptes[modele.kind] = modele._count.steps;
    }
    parProprietaire.set(modele.ownerKey, comptes);
  }

  const autorise = (moment: MomentSysteme) =>
    modeles.find((modele) => modele.ownerKey === CLE_INCUBATEUR && modele.kind === moment)
      ?.startupsMayExtend ?? false;

  const incubateur = parProprietaire.get(CLE_INCUBATEUR) ?? AUCUNE;

  const vides = [
    ...(incubateur.ONBOARDING === 0 ? ["d'arrivée"] : []),
    ...(incubateur.OFFBOARDING === 0 ? ["de départ"] : []),
  ];

  const connues = new Set(startups.map((startup) => startup.ghid));
  // Aucune clé étrangère ne relie un modèle à une startup, et c'est voulu :
  // `Person.startups` porte déjà des ghid sans FK. Ce rapprochement est donc le seul
  // endroit d'où se voit un modèle posé sur un identifiant qu'aucune collecte n'a rendu.
  // Un renommage amont n'y paraît pas, la collecte gardant l'ancienne ligne sous
  // `vanishedAt`.
  const orphelins = [...parProprietaire.keys()]
    .filter(
      (proprietaire) =>
        lireProprietaire(proprietaire).type === "startup" && !connues.has(proprietaire),
    )
    .sort((a, b) => a.localeCompare(b, "fr"));

  const profils = profilsDeclares();
  const profilsDetaches =
    profils === null
      ? []
      : [...parProprietaire]
          .flatMap(([proprietaire, comptes]) => {
            const lu = lireProprietaire(proprietaire);
            return lu.type === "profil" &&
              comptes.ONBOARDING + comptes.OFFBOARDING + comptes.complements > 0 &&
              !profils.some(({ cle }) => cle === lu.cle)
              ? [{ proprietaire, cle: lu.cle, comptes }]
              : [];
          })
          .sort((a, b) => a.cle.localeCompare(b.cle, "fr"));

  const nomDuProprietaire = (proprietaire: string): string => {
    const lu = lireProprietaire(proprietaire);
    switch (lu.type) {
      case "incubateur":
        return "Incubateur";
      case "profil":
        return `Profil ${profils?.find(({ cle }) => cle === lu.cle)?.libelle ?? lu.cle}`;
      case "startup":
        return startups.find((startup) => startup.ghid === lu.ghid)?.name ?? lu.ghid;
    }
  };

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <h1>Modèles de plan</h1>

      <p className={fr.cx("fr-text--lead")}>
        Un modèle liste les étapes à faire à la main, comme signer une charte ou ouvrir un accès
        dans un outil non collecté. Elles s'ajoutent aux étapes des connecteurs à l'ouverture d'un
        dossier.
      </p>

      <p className={fr.cx("fr-text--sm")}>{MODELE.effetSurLesPlans}</p>

      <section className={fr.cx("fr-mt-4w")}>
        <h2 className={fr.cx("fr-h5")}>Le modèle de l'incubateur</h2>
        <p>
          Il s'applique à tout le monde, et ses étapes passent devant celles des startups. Il
          autorise ou non les startups à compléter, pour les arrivées et pour les départs.
        </p>

        <Table
          headers={["Moment", "Étapes déclarées", "Les startups complètent"]}
          data={MOMENTS.map(({ moment, titre }) => [
            <Link key="m" href="/modeles/incubateur">
              {titre}
            </Link>,
            etapes(incubateur, moment),
            <Badge key="a" severity={autorise(moment) ? "success" : "warning"} small noIcon>
              {autorise(moment) ? "oui" : "non"}
            </Badge>,
          ])}
        />

        {vides.length > 0 ? (
          <Alert
            as="h3"
            className={fr.cx("fr-mt-2w")}
            severity="warning"
            title={MODELE.systemeVide.titre(vides)}
            description={MODELE.systemeVide.quoiFaire(incubateur.ONBOARDING === 0)}
          />
        ) : null}

        {sansSecondRegard ? (
          <Alert
            as="h3"
            className={fr.cx("fr-mt-2w")}
            severity="warning"
            title={MODELE.secondRegard.titre}
            description={MODELE.secondRegard.quoiFaire}
          />
        ) : null}

        <p className={fr.cx("fr-mt-2w")}>
          <Link className={fr.cx("fr-link")} href="/modeles/incubateur">
            Éditer le modèle de l'incubateur
          </Link>
        </p>
      </section>

      <section className={fr.cx("fr-mt-6w")}>
        <h2 className={fr.cx("fr-h5")}>Modèles libres</h2>
        <p>
          Ils s'appliquent à la demande depuis la fiche d'une personne, pour un changement d'équipe
          par exemple.
        </p>

        {libres.length === 0 ? (
          <p>{MODELE.libres.aucun}</p>
        ) : (
          <Table
            headers={["Modèle", "Étapes", "Compléments", "Les startups complètent"]}
            data={libres.map((libre) => [
              <Link key="m" href={cheminDuModeleLibre(libre.id)}>
                {libre.nom}
              </Link>,
              libre.etapes,
              libre.complements,
              <Badge
                key="a"
                severity={libre.startupsPeuventCompleter ? "success" : "warning"}
                small
                noIcon
              >
                {libre.startupsPeuventCompleter ? "oui" : "non"}
              </Badge>,
            ])}
          />
        )}

        <CreationDeModeleLibre />
      </section>

      <section className={fr.cx("fr-mt-6w")}>
        <h2 className={fr.cx("fr-h5")}>Les modèles des profils</h2>

        {profils === null ? <p>{MODELE.profils.illisible}</p> : null}
        {profils?.length === 0 ? <p>{MODELE.profils.aucun}</p> : null}
        {profils && profils.length > 0 ? (
          <Table
            headers={["Profil", "Arrivée", "Départ"]}
            data={profils.map(({ cle, libelle, base }) => {
              const proprietaire = proprietaireDeProfil(cle);
              const comptes = parProprietaire.get(proprietaire) ?? AUCUNE;
              return [
                <div key="p">
                  <Link href={cheminDuModele(proprietaire)}>{libelle}</Link>
                  {base ? (
                    <>
                      {" "}
                      <Badge severity="info" small noIcon>
                        toute arrivée
                      </Badge>
                    </>
                  ) : null}
                </div>,
                etapes(comptes, "ONBOARDING"),
                etapes(comptes, "OFFBOARDING"),
              ];
            })}
          />
        ) : null}
      </section>

      <section className={fr.cx("fr-mt-6w")}>
        <h2 className={fr.cx("fr-h5")}>Les modèles des startups</h2>
        <p>
          Les étapes d'une startup n'entrent dans un plan que si le modèle de l'incubateur
          l'autorise pour ce moment. Une étape déjà demandée par l'incubateur n'est pas répétée.
        </p>

        {startups.length === 0 ? (
          <p>
            Aucune startup n'est connue. La collecte du référentiel des startups n'a rien rendu.
          </p>
        ) : (
          <Table
            headers={["Startup", "Arrivée", "Départ"]}
            data={startups.map((startup) => {
              const comptes = parProprietaire.get(startup.ghid) ?? AUCUNE;
              return [
                <div key="s">
                  <Link href={`/startups/${encodeURIComponent(startup.ghid)}/modele`}>
                    {startup.name}
                  </Link>
                  {startup.vanishedAt ? (
                    <>
                      {" "}
                      <Badge severity="warning" small noIcon>
                        sortie
                      </Badge>
                    </>
                  ) : null}
                  <br />
                  <span className={fr.cx("fr-text--sm")}>{startup.ghid}</span>
                </div>,
                etapes(comptes, "ONBOARDING"),
                etapes(comptes, "OFFBOARDING"),
              ];
            })}
          />
        )}
      </section>

      {aAutomatiser.length > 0 ? (
        <section className={fr.cx("fr-mt-6w")}>
          <h2 className={fr.cx("fr-h5")}>Étapes à automatiser</h2>
          <Table
            headers={["Étape", "Modèle", "Moment", "Remplacée par"]}
            data={aAutomatiser.map((etape) => [
              etape.titre,
              <Link key="m" href={cheminDuModele(etape.proprietaire)}>
                {nomDuProprietaire(etape.proprietaire)}
              </Link>,
              etape.modeleLibre ? (
                <Link key="l" href={cheminDuModeleLibre(etape.modeleLibre.id)}>
                  {etape.modeleLibre.nom}
                </Link>
              ) : (
                MOMENTS.find(({ moment }) => moment === etape.moment)?.titre
              ),
              etape.remplaceePar,
            ])}
          />
        </section>
      ) : null}

      {profilsDetaches.length > 0 ? (
        <Alert
          as="h2"
          className={fr.cx("fr-mt-4w")}
          severity="warning"
          title={`${profilsDetaches.length} profil${profilsDetaches.length > 1 ? "s" : ""} absent${profilsDetaches.length > 1 ? "s" : ""} de la politique`}
          description={
            <>
              <p className={fr.cx("fr-mb-1w")}>{MODELE.profils.detaches}</p>
              <ul className={fr.cx("fr-mb-0")}>
                {profilsDetaches.map(({ proprietaire, cle, comptes }) => (
                  <li key={proprietaire}>
                    <Link href={cheminDuModele(proprietaire)}>{cle}</Link>{" "}
                    <span className={fr.cx("fr-text--sm")}>({repartition(comptes)})</span>
                  </li>
                ))}
              </ul>
            </>
          }
        />
      ) : null}

      {orphelins.length > 0 ? (
        <Alert
          as="h2"
          className={fr.cx("fr-mt-4w")}
          severity="warning"
          title={`${orphelins.length} modèle${orphelins.length > 1 ? "s" : ""} ne correspond${orphelins.length > 1 ? "ent" : ""} à aucune startup connue`}
          description={
            <>
              <p className={fr.cx("fr-mb-1w")}>{MODELE.orphelins.plusieurs}</p>
              <ul className={fr.cx("fr-mb-0")}>
                {orphelins.map((ghid) => {
                  const comptes = parProprietaire.get(ghid) ?? AUCUNE;
                  return (
                    <li key={ghid}>
                      <Link href={`/startups/${encodeURIComponent(ghid)}/modele`}>{ghid}</Link>{" "}
                      <span className={fr.cx("fr-text--sm")}>({repartition(comptes)})</span>
                    </li>
                  );
                })}
              </ul>
            </>
          }
        />
      ) : null}
    </main>
  );
}
