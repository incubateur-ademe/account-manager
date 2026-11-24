import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Breadcrumb } from "@codegouvfr/react-dsfr/Breadcrumb";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { resumeParSysteme } from "@/core/acces";
import { estPhaseTerminale } from "@/core/appartenance";
import { fraicheurDe } from "@/core/collecte";
import { ETATS_VIVANTS } from "@/core/dossier";
import { LIBELLE_CONSTAT } from "@/core/libelle-constat";
import { type RattachementManuel, startupsEffectives } from "@/core/rattachement-startup";
import { accesDesMembres, assemblerLesServices, signauxDesServices } from "@/core/services-startup";
import {
  assemblerMembres,
  type MembreATraiter,
  phaseNonRelue,
  repartirLeLot,
  repartirLesMembres,
} from "@/core/startups";
import { lireLesAcces, NOMMAGE } from "@/lib/acces";
import { phasesDesStartups } from "@/lib/appartenance";
import { prisma } from "@/lib/db";
import { policy } from "@/lib/policy";
import { lireLesServicesDeLaStartup } from "@/lib/services-startup";
import { requireOperateur } from "@/lib/session";
import { dernierPassageAbouti } from "@/lib/sync/perimetre";
import { dateFr } from "@/ui/dates";

import { CeQuIlYAAFaire } from "./CeQuIlYAAFaire";
import { EnTeteDeStartup, SELECTION_EN_TETE } from "./EnTete";
import { motifsDeLaStartup } from "./motifs";
import type { PersonneProposable } from "./RattacherPersonne";
import { gardeUnAcces, type LigneMembre, SectionMembres } from "./SectionMembres";
import { TraitementDuLot } from "./TraitementDuLot";

export const dynamic = "force-dynamic";

/**
 * Une table indexée par chaîne plutôt qu'un transtypage vers l'union des constats
 * traités : l'enum de la base en porte davantage, et affirmer au compilateur que
 * l'un est l'autre le rendrait muet le jour où un type non traité arrive ici.
 */
const TITRE_CONSTAT: ReadonlyMap<string, string> = new Map(
  Object.entries(LIBELLE_CONSTAT).map(([kind, libelle]) => [kind, libelle.titre]),
);

interface Props {
  params: Promise<{ ghid: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requireOperateur();

  const { ghid } = await params;
  const startup = await prisma.startup.findUnique({ where: { ghid }, select: { name: true } });

  return { title: startup ? startup.name : "Startup introuvable" };
}

export default async function FicheStartupPage({ params }: Props) {
  await requireOperateur();

  const { ghid } = await params;
  const { thresholds, startups: reglesStartups } = policy();
  const today = new Date();

  const [startup, dernierePasse, personnes, proposables, phases, servicesLus] = await Promise.all([
    prisma.startup.findUnique({
      where: { ghid },
      select: { ...SELECTION_EN_TETE, lastSeenAt: true },
    }),
    dernierPassageAbouti(),
    // Ni `until` ni la date du jour ne bornent cette lecture : les rattachements
    // qu'une échéance a rattrapés sont précisément ceux dont le noyau tire la liste
    // des expirés, et les écarter ici la viderait sans que rien ne le dise.
    prisma.person.findMany({
      where: {
        OR: [
          { startups: { has: ghid } },
          { startupAssignments: { some: { startupGhid: ghid, endedAt: null } } },
        ],
      },
      select: {
        id: true,
        username: true,
        fullname: true,
        missionEnd: true,
        vanishedAt: true,
        attachment: true,
        startups: true,
        startupAssignments: {
          where: { endedAt: null },
          select: { id: true, startupGhid: true, until: true, endedAt: true },
        },
        scopeOverride: { select: { decision: true } },
        // Un départ déjà ouvert désigne un geste en cours : la ligne reste cochable,
        // mais elle n'est pas proposée d'avance. Borné au départ : le motif qui la
        // consomme annonce un départ en cours, et une arrivée remontée ici le ferait
        // mentir.
        accessCases: {
          where: { kind: "OFFBOARDING", state: { in: [...ETATS_VIVANTS] } },
          select: { id: true },
        },
      },
    }),
    // Quatre-vingt-quinze personnes : une lecture complète coûte moins qu'une
    // recherche par frappe, et le champ propose alors les mêmes que l'écran des
    // personnes, y compris celles qui ne sont pas encore rattachées ici.
    prisma.person.findMany({
      select: { username: true, fullname: true, missionEnd: true, vanishedAt: true },
      orderBy: { fullname: "asc" },
    }),
    phasesDesStartups(),
    lireLesServicesDeLaStartup(ghid),
  ]);

  if (!startup) {
    notFound();
  }

  const services = assemblerLesServices({
    ghid: startup.ghid,
    ...servicesLus,
    aujourdHui: today,
    nommage: NOMMAGE,
  });

  const accesLus = await lireLesAcces(personnes.map((personne) => personne.id));
  const resumes = new Map(
    personnes.map((personne) => [
      personne.username,
      resumeParSysteme(accesLus.get(personne.id) ?? [], NOMMAGE),
    ]),
  );
  const accesParMembre = accesDesMembres(
    services,
    new Map([...resumes].map(([username, resume]) => [username, resume.map((r) => r.systeme)])),
  );

  // Le noyau rend le rattachement qu'on lui a passé et non une copie : son identité
  // d'objet relie la ligne à son identifiant sans redire ici la règle qui, de deux
  // rattachements ouverts sur le même couple, désigne celui qui s'affiche.
  const identifiants = new Map<RattachementManuel, string>();
  const rattachables = personnes.map(({ startupAssignments, ...personne }) => {
    for (const rattachement of startupAssignments) {
      identifiants.set(rattachement, rattachement.id);
    }
    return { ...personne, rattachementsManuels: startupAssignments };
  });

  const { membres, echus } = assemblerMembres(ghid, rattachables, today, thresholds);
  const lignes: LigneMembre[] = membres.map((membre) => ({
    ...membre,
    acces: accesParMembre.get(membre.username) ?? { ici: [], ailleurs: [] },
    idManuel: membre.manuel === null ? null : (identifiants.get(membre.manuel) ?? null),
  }));
  const groupes = repartirLesMembres(lignes, gardeUnAcces);

  const personnesProposables: PersonneProposable[] = proposables.map((personne) => ({
    username: personne.username,
    fullname: personne.fullname,
    missionEnd: personne.missionEnd?.toISOString().slice(0, 10) ?? null,
    disparue: personne.vanishedAt !== null,
  }));

  const usernames = membres.map((membre) => membre.username);
  const constats =
    usernames.length === 0
      ? []
      : await prisma.finding.findMany({
          where: { closedAt: null, person: { username: { in: usernames } } },
          select: {
            id: true,
            kind: true,
            severity: true,
            dedupKey: true,
            person: { select: { username: true } },
          },
        });

  const constatsInactifs = new Map(
    constats.flatMap((constat) =>
      constat.kind === "INACTIVE_STARTUP" && constat.person
        ? [[constat.person.username, constat.dedupKey] as const]
        : [],
    ),
  );

  const fiches = new Map(personnes.map((personne) => [personne.username, personne]));
  const aTraiter: MembreATraiter[] = membres.map((membre) => {
    const fiche = fiches.get(membre.username);
    return {
      ...membre,
      startupsEffectives:
        fiche === undefined
          ? []
          : startupsEffectives(fiche.startups, fiche.startupAssignments, today),
      dossierVivant: (fiche?.accessCases.length ?? 0) > 0,
      surcharge: fiche?.scopeOverride != null,
      constatOuvert: constatsInactifs.get(membre.username) ?? null,
      disparue: fiche?.vanishedAt != null,
    };
  });
  const candidats = repartirLeLot(startup.ghid, aTraiter, phases, reglesStartups.terminalPhases);

  const parType = new Map<string, number>();
  for (const constat of constats) {
    parType.set(constat.kind, (parType.get(constat.kind) ?? 0) + 1);
  }

  const motifs = motifsDeLaStartup({
    ghid: startup.ghid,
    ...signauxDesServices(services),
    anciensAvecAcces: groupes.anciensAvecAcces.length,
    constats: {
      personnes: new Set(
        constats.flatMap((constat) => (constat.person ? [constat.person.username] : [])),
      ).size,
      types: [...parType]
        .map(([kind, nombre]) => ({ titre: TITRE_CONSTAT.get(kind) ?? kind, nombre }))
        .sort((a, b) => b.nombre - a.nombre || a.titre.localeCompare(b.titre, "fr")),
      gravites: constats.map((constat) => constat.severity),
    },
    incertains: membres.reduce(
      (total, membre) =>
        total +
        (resumes.get(membre.username) ?? []).reduce(
          (somme, systeme) =>
            somme + systeme.incertains.reduce((n, incertain) => n + incertain.nombre, 0),
          0,
        ),
      0,
    ),
  });

  const terminale = estPhaseTerminale(startup.currentPhase, new Set(reglesStartups.terminalPhases));
  const fraicheur = fraicheurDe(dernierePasse, today, thresholds.collectStaleHours);

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <Breadcrumb
        currentPageLabel={startup.name}
        homeLinkProps={{ href: "/" }}
        segments={[{ label: "Startups", linkProps: { href: "/startups" } }]}
      />

      <EnTeteDeStartup startup={startup} onglet="membres" />

      {fraicheur.perimee ? (
        <Alert
          as="h2"
          className={fr.cx("fr-mb-3w")}
          severity="warning"
          title="Ce que montre cet écran n'est plus à jour"
          description={
            fraicheur.heures === null
              ? "Aucune collecte n'a encore abouti. Rien de ce qu'affiche cette page ne vient d'une observation."
              : `La dernière collecte aboutie remonte à ${fraicheur.heures} heures, au-delà des ${thresholds.collectStaleHours} heures admises. La phase, les membres et leurs échéances sont gelés depuis.`
          }
        />
      ) : null}

      {/* La collecte des startups est enveloppée dans un try/catch qui ne dégrade pas
          le run du périmètre : elle peut échouer toutes les nuits pendant que
          l'indicateur de fraîcheur reste au vert. Cette alerte est le seul endroit d'où
          le trou se voit. */}
      {dernierePasse !== null && phaseNonRelue(startup, dernierePasse) ? (
        <Alert
          as="h2"
          className={fr.cx("fr-mb-3w")}
          severity="warning"
          title="La dernière collecte n'a pas relu cette startup"
          description={
            <>
              Sa phase a été constatée le {dateFr.format(startup.lastSeenAt)}. Le passage du{" "}
              {dateFr.format(dernierePasse)} ne l'a ni revue ni déclarée sortie.{" "}
              <Link className={fr.cx("fr-link")} href="/collectes">
                Voir les collectes
              </Link>
            </>
          }
        />
      ) : null}

      {/* Deux dates et non une : la disparition se constate au passage qui ne revoit
          plus la startup, et une collecte partielle interdit de la dater, si bien que
          le constat peut tomber des mois après le fait. Les confondre ferait croire
          que les accès ne survivent que depuis le jour du constat. */}
      {startup.vanishedAt ? (
        <Alert
          as="h2"
          className={fr.cx("fr-mb-3w")}
          severity="warning"
          title="Cette startup n'est plus rendue par l'incubateur"
          description={`Dernière observation le ${dateFr.format(startup.lastSeenAt)}, disparition constatée le ${dateFr.format(startup.vanishedAt)}. La phase affichée est la dernière connue, pas un fait d'aujourd'hui. Une co-incubation retirée, un identifiant renommé et un abandon donnent ici le même symptôme.${lignes.length > 0 ? " Les personnes ci-dessous gardent leurs accès." : ""}`}
        />
      ) : null}

      <CeQuIlYAAFaire motifs={motifs} />

      <SectionMembres
        ghid={startup.ghid}
        nomStartup={startup.name}
        groupes={groupes}
        echus={echus}
        sansRessource={services.length === 0}
        collecteJamaisFaite={dernierePasse === null}
        sortieLe={startup.vanishedAt}
        personnesProposables={personnesProposables}
      />

      {/* Sur une startup qui tourne, il n'y a rien à traiter en lot : le bloc n'existe
          que là où la question se pose, une phase terminale ou une sortie de
          l'incubateur, et seulement s'il reste quelqu'un dessus. */}
      {(terminale || startup.vanishedAt !== null) && candidats.length > 0 ? (
        <TraitementDuLot ghid={startup.ghid} nomStartup={startup.name} candidats={candidats} />
      ) : null}
    </main>
  );
}
