import { fr } from "@codegouvfr/react-dsfr";
import { Badge } from "@codegouvfr/react-dsfr/Badge";
import { Breadcrumb } from "@codegouvfr/react-dsfr/Breadcrumb";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment } from "react";
import { connecteur } from "@/connectors";
import {
  assemblerLesServices,
  type LigneDAccesDeStartup,
  type RessourceTenue,
  suggererRessources,
} from "@/core/services-startup";
import { NOMMAGE } from "@/lib/acces";
import { prisma } from "@/lib/db";
import { lireLesRessourcesRattachables, lireLesServicesDeLaStartup } from "@/lib/services-startup";
import { requireOperateur } from "@/lib/session";
import { Absent } from "@/ui/Absent";
import { dateFr } from "@/ui/dates";
import { RATTACHEMENT_IDENTITE } from "@/ui/severites";
import { TableCustom } from "@/ui/TableCustom";

import {
  BoutonDetacher,
  BoutonRattacher,
  ChoisirUneRessource,
  type GroupeDeRessources,
} from "./Rattachement";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ ghid: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requireOperateur();

  const { ghid } = await params;
  const startup = await prisma.startup.findUnique({ where: { ghid }, select: { name: true } });

  return { title: startup ? `Services de ${startup.name}` : "Startup introuvable" };
}

function Titulaire({ ligne }: { ligne: LigneDAccesDeStartup }) {
  const { titulaire } = ligne;
  switch (titulaire.type) {
    case "personne":
      return (
        <span>
          <Link href={`/personnes/${encodeURIComponent(titulaire.username)}`}>
            {titulaire.fullname}
          </Link>
          {titulaire.horsEquipe ? (
            <>
              <br />
              <Badge severity="info" small noIcon>
                Hors équipe
              </Badge>
            </>
          ) : null}
        </span>
      );
    case "compte-de-service":
      return (
        <span>
          {titulaire.libelle}
          <br />
          <Badge severity="info" small noIcon>
            Compte de service
          </Badge>
        </span>
      );
    case "isole":
      return (
        <Badge severity="warning" small noIcon>
          Compte isolé
        </Badge>
      );
  }
}

function Ressources({ ressources }: { ressources: readonly RessourceTenue[] }) {
  return ressources.map((ressource, rang) => (
    <Fragment key={`${ressource.libelle}|${ressource.url}`}>
      {rang > 0 ? <br /> : null}
      <Ressource libelle={ressource.libelle} url={ressource.url} />
    </Fragment>
  ));
}

function Compte({ ligne }: { ligne: LigneDAccesDeStartup }) {
  const rattachement = RATTACHEMENT_IDENTITE[ligne.rattachement];
  // Un compte isolé porte déjà sa marque dans la colonne voisine : la redire ici
  // doublerait le signal sur la même ligne.
  const incertain = !rattachement.sur && ligne.titulaire.type === "personne";
  return (
    <span>
      {ligne.compte}
      {incertain ? (
        <>
          <br />
          <Badge severity="warning" small noIcon>
            {rattachement.libelle}
          </Badge>
        </>
      ) : null}
    </span>
  );
}

function Ressource({ libelle, url }: { libelle: string; url: string | null }) {
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" title={`${libelle}, nouvelle fenêtre`}>
      {libelle}
    </a>
  ) : (
    libelle
  );
}

export default async function ServicesDeLaStartupPage({ params }: Props) {
  await requireOperateur();

  const { ghid } = await params;
  const [startup, lecture, rattachables, passages] = await Promise.all([
    prisma.startup.findUnique({ where: { ghid }, select: { ghid: true, name: true } }),
    lireLesServicesDeLaStartup(ghid),
    lireLesRessourcesRattachables(),
    prisma.syncRun.findMany({
      where: { capability: "list", status: { in: ["OK", "PARTIAL"] } },
      orderBy: { startedAt: "desc" },
      distinct: ["provider"],
      select: { provider: true, startedAt: true },
    }),
  ]);

  if (!startup) {
    notFound();
  }

  const services = assemblerLesServices({
    ghid: startup.ghid,
    ...lecture,
    aujourdHui: new Date(),
    nommage: NOMMAGE,
  });
  const dernierPassage = new Map(passages.map((passage) => [passage.provider, passage.startedAt]));

  const suggestions = suggererRessources({
    startup,
    ressources: rattachables.ressources,
    rattacheesQuelquePart: rattachables.rattacheesQuelquePart,
  });

  const rattacheesIci = new Set(
    lecture.rattachements.map((rattachement) => rattachement.resourceId),
  );
  const libelles = new Map(
    rattachables.ressources.map((ressource) => [ressource.id, ressource.label]),
  );
  const parSysteme = new Map<string, { id: string; libelle: string }[]>();
  for (const ressource of rattachables.ressources) {
    const couverte =
      rattacheesIci.has(ressource.id) ||
      (ressource.parentId !== null && rattacheesIci.has(ressource.parentId));
    if (couverte) {
      continue;
    }
    const parent = ressource.parentId === null ? undefined : libelles.get(ressource.parentId);
    const systeme = NOMMAGE.systeme(ressource.provider);
    parSysteme.set(systeme, [
      ...(parSysteme.get(systeme) ?? []),
      { id: ressource.id, libelle: parent ? `${ressource.label} (${parent})` : ressource.label },
    ]);
  }
  const groupes: GroupeDeRessources[] = [...parSysteme]
    .map(([systeme, ressources]) => ({
      systeme,
      ressources: ressources.sort((a, b) => a.libelle.localeCompare(b.libelle, "fr")),
    }))
    .sort((a, b) => a.systeme.localeCompare(b.systeme, "fr"));

  const rattachees = services.flatMap((service) =>
    service.rattachees.map((ressource) => ({ ...ressource, systeme: service.systeme })),
  );
  const lignes = services.flatMap((service) => service.acces);
  const acces = lignes.reduce((total, ligne) => total + ligne.ressources.length, 0);
  const horsEquipe = new Set(
    lignes.flatMap(({ titulaire }) =>
      titulaire.type === "personne" && titulaire.horsEquipe ? [titulaire.username] : [],
    ),
  ).size;

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <Breadcrumb
        currentPageLabel="Services"
        homeLinkProps={{ href: "/" }}
        segments={[
          { label: "Startups", linkProps: { href: "/startups" } },
          {
            label: startup.name,
            linkProps: { href: `/startups/${encodeURIComponent(startup.ghid)}` },
          },
        ]}
      />

      <h1 className={fr.cx("fr-mb-1w")}>Les services de {startup.name}</h1>
      <p>
        {rattachees.length} ressource{rattachees.length > 1 ? "s" : ""} rattachée
        {rattachees.length > 1 ? "s" : ""}, {acces} accès constaté
        {acces > 1 ? "s" : ""}
        {horsEquipe > 0
          ? `, dont ${horsEquipe} personne${horsEquipe > 1 ? "s" : ""} hors de l'équipe`
          : ""}
        .
      </p>

      {services.length === 0 ? (
        <p>
          Aucune ressource n'est rattachée à cette startup. Rattachez ci-dessous ses équipes et ses
          projets pour voir qui y a accès.
        </p>
      ) : null}

      {services.map((service) => {
        const passage = dernierPassage.get(service.provider);
        const accesNonLus = connecteur(service.provider)?.contract.accesNonLus;
        return (
          <section key={service.provider} className={fr.cx("fr-mt-4w")}>
            <h2 className={fr.cx("fr-h5", "fr-mb-1v")}>{service.systeme}</h2>
            <p className={fr.cx("fr-text--sm")}>
              {passage ? (
                `Dernière collecte le ${dateFr.format(passage)}`
              ) : (
                <Absent mention="jamais collecté" />
              )}
            </p>
            {accesNonLus ? (
              <p>{accesNonLus}</p>
            ) : service.acces.length === 0 ? (
              <p>Aucun accès constaté sur ses ressources rattachées.</p>
            ) : (
              <TableCustom
                compact
                header={[
                  { children: "Personne" },
                  { children: "Compte" },
                  { children: "Rôle" },
                  { children: "Ressources" },
                  { children: "Constaté depuis" },
                ]}
                body={service.acces.map((ligne) => ({
                  key: `${ligne.compte}|${ligne.role}`,
                  row: [
                    { children: <Titulaire ligne={ligne} /> },
                    { children: <Compte ligne={ligne} /> },
                    { children: ligne.role },
                    { children: <Ressources ressources={ligne.ressources} /> },
                    { children: dateFr.format(ligne.constateDepuis) },
                  ],
                }))}
              />
            )}
          </section>
        );
      })}

      {rattachees.length > 0 ? (
        <section className={fr.cx("fr-mt-6w")}>
          <h2 className={fr.cx("fr-h5")}>Ressources rattachées</h2>
          <TableCustom
            compact
            header={[
              { children: "Système" },
              { children: "Ressource" },
              { children: "Contenus" },
              { children: "Rattachée le" },
              { children: "" },
            ]}
            body={rattachees.map((ressource) => ({
              key: ressource.rattachementId,
              row: [
                { children: ressource.systeme },
                { children: <Ressource libelle={ressource.libelle} url={ressource.url} /> },
                {
                  children:
                    ressource.contenus === 0 ? <Absent mention="aucun" /> : ressource.contenus,
                },
                {
                  children: `${dateFr.format(ressource.rattacheeLe)}, par ${ressource.rattacheePar}`,
                },
                { children: <BoutonDetacher rattachementId={ressource.rattachementId} /> },
              ],
            }))}
          />
        </section>
      ) : null}

      <section className={fr.cx("fr-mt-6w")}>
        <h2 className={fr.cx("fr-h5")}>Rattacher des ressources</h2>
        {suggestions.length === 0 ? (
          <p>Aucune ressource libre ne reprend le nom de la startup.</p>
        ) : (
          <>
            <p>Le libellé de ces ressources reprend un mot du nom de la startup.</p>
            <TableCustom
              compact
              header={[{ children: "Système" }, { children: "Ressource" }, { children: "" }]}
              body={suggestions.map((ressource) => ({
                key: ressource.id,
                row: [
                  { children: NOMMAGE.systeme(ressource.provider) },
                  { children: <Ressource libelle={ressource.label} url={ressource.url} /> },
                  {
                    children: (
                      <BoutonRattacher
                        ghid={startup.ghid}
                        resourceIds={[ressource.id]}
                        libelle="Rattacher"
                      />
                    ),
                  },
                ],
              }))}
            />
            {suggestions.length > 1 ? (
              <div className={fr.cx("fr-mt-3w")}>
                <BoutonRattacher
                  ghid={startup.ghid}
                  resourceIds={suggestions.map((ressource) => ressource.id)}
                  libelle={`Rattacher les ${suggestions.length} suggestions`}
                  principal
                />
              </div>
            ) : null}
          </>
        )}

        {groupes.length > 0 ? (
          <div className={fr.cx("fr-mt-4w")}>
            <ChoisirUneRessource ghid={startup.ghid} groupes={groupes} />
          </div>
        ) : null}
      </section>
    </main>
  );
}
