import { fr } from "@codegouvfr/react-dsfr";
import { Accordion } from "@codegouvfr/react-dsfr/Accordion";
import { Badge } from "@codegouvfr/react-dsfr/Badge";
import { Breadcrumb } from "@codegouvfr/react-dsfr/Breadcrumb";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment, type JSX, type ReactNode } from "react";
import { connecteur } from "@/connectors";
import { fraicheurDe } from "@/core/collecte";
import {
  assemblerLesServices,
  type GroupeDeRessources,
  type LigneDAccesDeStartup,
  type RessourceTenue,
  repartirLesAcces,
  suggererRessources,
} from "@/core/services-startup";
import { NOMMAGE } from "@/lib/acces";
import { prisma } from "@/lib/db";
import { policy } from "@/lib/policy";
import { lireLesRessourcesRattachables, lireLesServicesDeLaStartup } from "@/lib/services-startup";
import { requireOperateur } from "@/lib/session";
import { dateCourte } from "@/ui/dates";
import { RATTACHEMENT_IDENTITE } from "@/ui/severites";
import { TableCustom } from "@/ui/TableCustom";

import { EnTeteDeStartup, SELECTION_EN_TETE } from "../EnTete";
import { BoutonDetacher, BoutonRattacher, ChoisirUneRessource } from "./Rattachement";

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
              {" "}
              <Badge as="span" severity="info" small noIcon>
                Hors équipe
              </Badge>
            </>
          ) : null}
        </span>
      );
    case "compte-de-service":
      return (
        <span>
          {titulaire.libelle}{" "}
          <Badge as="span" severity="info" small noIcon>
            Compte de service
          </Badge>
        </span>
      );
    case "isole":
      return (
        <Badge as="span" severity="warning" small noIcon>
          Compte isolé
        </Badge>
      );
  }
}

/**
 * Une par ligne. Mises à la suite, elles laissaient un séparateur pendre au bout de
 * chaque ligne dès qu'un libellé ne tenait pas à côté du précédent, et plusieurs
 * libellés portent eux-mêmes une virgule.
 */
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
          {" "}
          <Badge as="span" severity="warning" small noIcon>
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

/**
 * Les deux tableaux d'accès partagent leurs colonnes et leurs largeurs. Posés l'un sous
 * l'autre avec des colonnes calculées chacune sur son contenu, ils ne s'alignaient sur
 * rien et se lisaient comme deux écrans différents.
 */
const COLONNES = [
  { titre: "Système", largeur: "13%" },
  { titre: "Titulaire", largeur: "18%" },
  { titre: "Compte", largeur: "20%" },
  { titre: "Rôle", largeur: "13%" },
  { titre: "Ressources", largeur: "26%" },
  { titre: "Constaté depuis", largeur: "10%" },
] as const;

const EN_TETES = COLONNES.map(({ titre }) => ({ children: titre }));

type Cellule = JSX.IntrinsicElements["td"];

interface LigneDeTableau {
  key: string;
  row: Cellule[];
}

function cellulesDAcces(systeme: ReactNode, ligne: LigneDAccesDeStartup): Cellule[] {
  return [
    systeme,
    <Titulaire key="titulaire" ligne={ligne} />,
    <Compte key="compte" ligne={ligne} />,
    ligne.role,
    <Ressources key="ressources" ressources={ligne.ressources} />,
    dateCourte.format(ligne.constateDepuis),
  ].map((children, rang) => ({
    children,
    style: { width: COLONNES[rang]?.largeur, whiteSpace: "normal" as const },
  }));
}

export default async function ServicesDeLaStartupPage({ params }: Props) {
  await requireOperateur();

  const { ghid } = await params;
  const [startup, lecture, rattachables, passages] = await Promise.all([
    prisma.startup.findUnique({ where: { ghid }, select: SELECTION_EN_TETE }),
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
  const { aVerifier, parSysteme } = repartirLesAcces(services);
  const constatesSur = new Map(services.map((service) => [service.provider, service.acces.length]));
  const dernierPassage = new Map(passages.map((passage) => [passage.provider, passage.startedAt]));
  const maintenant = new Date();
  const seuilDeFraicheur = policy().thresholds.collectStaleHours;

  // Un seul tableau pour tous les systèmes. Le nom d'un système ne s'écrit que sur sa
  // première ligne, et sa collecte ne se dit que si elle manque ou date : la même date
  // répétée sous chaque système n'apprenait rien.
  const lignesDeLEquipe = parSysteme.flatMap((service): LigneDeTableau[] => {
    const passage = dernierPassage.get(service.provider);
    const retard =
      passage === undefined
        ? "jamais collecté"
        : fraicheurDe(passage, maintenant, seuilDeFraicheur).perimee
          ? `collecte du ${dateCourte.format(passage)}`
          : null;
    // En texte et non en badge : plus large que sa colonne, le badge se coupait en deux
    // et décalait ce tableau par rapport à celui du dessus.
    const systeme = (
      <span>
        <strong>{service.systeme}</strong>
        {retard === null ? null : (
          <>
            <br />
            <span
              className={fr.cx("fr-text--xs")}
              style={{ color: "var(--text-default-warning)", whiteSpace: "nowrap" }}
            >
              {retard}
            </span>
          </>
        )}
      </span>
    );

    const sansLigne =
      connecteur(service.provider)?.contract.accesNonLus ??
      (service.acces.length > 0
        ? null
        : (constatesSur.get(service.provider) ?? 0) > 0
          ? "Aucun accès tenu par l'équipe."
          : "Aucun accès constaté sur ses ressources rattachées.");
    if (sansLigne !== null) {
      return [
        {
          key: service.provider,
          row: [
            {
              children: systeme,
              style: { width: COLONNES[0].largeur, whiteSpace: "normal" as const },
            },
            {
              colSpan: COLONNES.length - 1,
              style: { whiteSpace: "normal" as const },
              children: sansLigne,
            },
          ],
        },
      ];
    }

    return service.acces.map((ligne, rang) => ({
      key: `${service.provider}|${ligne.compte}|${ligne.role}`,
      row: cellulesDAcces(
        // Redit hors écran sur les lignes suivantes : un lecteur d'écran lit une cellule
        // sans voir celle du dessus.
        rang === 0 ? systeme : <span className={fr.cx("fr-sr-only")}>{service.systeme}</span>,
        ligne,
      ),
    }));
  });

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
  const parNomDeSysteme = new Map<string, { id: string; libelle: string }[]>();
  for (const ressource of rattachables.ressources) {
    const couverte =
      rattacheesIci.has(ressource.id) ||
      (ressource.parentId !== null && rattacheesIci.has(ressource.parentId));
    if (couverte) {
      continue;
    }
    const parent = ressource.parentId === null ? undefined : libelles.get(ressource.parentId);
    const systeme = NOMMAGE.systeme(ressource.provider);
    parNomDeSysteme.set(systeme, [
      ...(parNomDeSysteme.get(systeme) ?? []),
      { id: ressource.id, libelle: parent ? `${ressource.label} (${parent})` : ressource.label },
    ]);
  }
  const groupes: GroupeDeRessources[] = [...parNomDeSysteme]
    .map(([systeme, ressources]) => ({
      systeme,
      ressources: ressources.sort((a, b) => a.libelle.localeCompare(b.libelle, "fr")),
    }))
    .sort((a, b) => a.systeme.localeCompare(b.systeme, "fr"));

  const rattachees = services.flatMap((service) =>
    service.rattachees.map((ressource) => ({ ...ressource, systeme: service.systeme })),
  );
  const isoles = aVerifier.some(({ titulaire }) => titulaire.type === "isole");

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <Breadcrumb
        currentPageLabel={startup.name}
        homeLinkProps={{ href: "/" }}
        segments={[{ label: "Startups", linkProps: { href: "/startups" } }]}
      />

      <EnTeteDeStartup startup={startup} onglet="services" />

      {services.length === 0 ? (
        <p>
          Aucune ressource n'est rattachée à cette startup. Rattachez ci-dessous ses équipes et ses
          projets pour voir qui y a accès.
        </p>
      ) : null}

      {/* En tête et tous systèmes confondus : c'est l'écart que cet écran existe pour
          montrer, et rangé par système il se perdait entre les lignes de l'équipe. */}
      {aVerifier.length > 0 ? (
        <section className={fr.cx("fr-mb-5w")}>
          <h2 className={fr.cx("fr-h5")}>Accès à vérifier</h2>
          <TableCustom
            compact
            header={EN_TETES}
            body={aVerifier.map((ligne) => ({
              key: `${ligne.systeme}|${ligne.compte}|${ligne.role}`,
              row: cellulesDAcces(ligne.systeme, ligne),
            }))}
          />
          {isoles ? (
            <p className={fr.cx("fr-mt-2w", "fr-mb-0")}>
              <Link className={fr.cx("fr-link", "fr-text--sm")} href="/comptes-isoles">
                Traiter les comptes isolés
              </Link>
            </p>
          ) : null}
        </section>
      ) : null}

      {lignesDeLEquipe.length > 0 ? (
        <section className={fr.cx("fr-mb-5w")}>
          <h2 className={fr.cx("fr-h5")}>Accès de l'équipe</h2>
          <TableCustom compact header={EN_TETES} body={lignesDeLEquipe} />
        </section>
      ) : null}

      {/* Replié dès qu'une ressource est rattachée : rattacher se fait une fois, lire
          les accès se fait à chaque visite, et le réglage occupait la moitié de l'écran. */}
      <Accordion
        titleAs="h2"
        label={`Gérer les ressources rattachées (${rattachees.length})`}
        defaultExpanded={rattachees.length === 0}
      >
        {rattachees.length > 0 ? (
          <>
            <h3 className={fr.cx("fr-h6")}>Ressources rattachées</h3>
            <TableCustom
              compact
              className={fr.cx("fr-mb-4w")}
              header={[
                { children: "Système" },
                { children: "Ressource" },
                { children: "Rattachée le" },
                { children: "" },
              ]}
              body={rattachees.map((ressource) => ({
                key: ressource.rattachementId,
                row: [
                  { children: ressource.systeme },
                  { children: <Ressource libelle={ressource.libelle} url={ressource.url} /> },
                  { children: dateCourte.format(ressource.rattacheeLe) },
                  { children: <BoutonDetacher rattachementId={ressource.rattachementId} /> },
                ],
              }))}
            />
          </>
        ) : null}

        <h3 className={fr.cx("fr-h6")}>Rattacher des ressources</h3>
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
      </Accordion>
    </main>
  );
}
