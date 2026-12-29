import { fr } from "@codegouvfr/react-dsfr";
import { Accordion } from "@codegouvfr/react-dsfr/Accordion";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Badge } from "@codegouvfr/react-dsfr/Badge";
import { Breadcrumb } from "@codegouvfr/react-dsfr/Breadcrumb";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PorteurDeRemises } from "@/app/dossiers/[id]/PorteurDeRemises";
import { modelesLibres } from "@/app/modeles/lecture";
import { connecteur, lisLesComptes } from "@/connectors";
import { lignesDAcces } from "@/core/acces";
import {
  estPhaseTerminale,
  LIBELLE_APPARTENANCE,
  libelleAppartenance,
  surchargeSuperflue,
} from "@/core/appartenance";
import {
  ageDuReleveDeLaTrace,
  FOURNISSEUR_PERIMETRE,
  fichesSansReponse,
  fraicheurDe,
  nonRendueAuDernierPassage,
} from "@/core/collecte";
import type { ConstatKind } from "@/core/constat";
import type { ActeurNomme, Declarant } from "@/core/dossier";
import { ETATS_VIVANTS } from "@/core/dossier";
import { ficheEditable, RAISON_NON_EDITABLE } from "@/core/fiche-manuelle";
import { LIBELLE_CONSTAT } from "@/core/libelle-constat";
import { nomDuDossier } from "@/core/libelle-dossier";
import { echeanceEffective, enCours, startupsEffectives } from "@/core/rattachement-startup";
import { LIBELLE_STATUT, statutDePersonne } from "@/core/statut";
import { lireLesAcces, NOMMAGE } from "@/lib/acces";
import { precisionsDesAccesEchus } from "@/lib/acces-echus";
import { appartenanceDeLaLigne } from "@/lib/appartenance";
import { profilsOfferts } from "@/lib/arrivee";
import { prisma } from "@/lib/db";
import { toleranceDesComptes } from "@/lib/derogation";
import { profilsDesDernieresArrivees } from "@/lib/dossier";
import { env } from "@/lib/env";
import { policy } from "@/lib/policy";
import { requireOperateur } from "@/lib/session";
import { dernierPassageAbouti, dernierPassageComplet } from "@/lib/sync/perimetre";
import { Absent } from "@/ui/Absent";
import { dateFr } from "@/ui/dates";
import { SEVERITE_STATUT } from "@/ui/severites";
import { TableCustom } from "@/ui/TableCustom";
import { tolerance } from "@/ui/tolerance";
import { ActionsDePage } from "./ActionsDePage";
import { CeQuiAppelleUneAction } from "./CeQuiAppelleUneAction";
import { Champ } from "./Champs";
import { gesteEnAttente } from "./geste-en-attente";
import { gestesConfirmes } from "./gestes-confirmes";
import { expliquerStatut, SEVERITE_APPARTENANCE, SOURCE, STATUT_A_TRAITER } from "./libelles";
import { motifsDAction } from "./motifs";
import { SectionAcces } from "./SectionAcces";
import { SectionComptesExternes } from "./SectionComptesExternes";
import { SectionGeste } from "./SectionGeste";
import { GestesSoldes, SectionGesteEnCours } from "./SectionGestesConfirmes";
import { objetsDeLaFiche, SectionObjetsPossedes } from "./SectionObjetsPossedes";
import { SectionStartups } from "./SectionStartups";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ username: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requireOperateur();

  const { username } = await params;
  const personne = await prisma.person.findUnique({
    where: { username },
    select: { fullname: true },
  });

  return { title: personne ? personne.fullname : "Personne introuvable" };
}

export default async function FichePersonnePage({ params, searchParams }: Props) {
  const operateur = await requireOperateur();

  const { username } = await params;
  const { edition } = await searchParams;
  const { thresholds, startups: reglesStartups, scope } = policy();
  // Lus ici plutôt que dans la modale : la politique vit dans un fichier, et les deux
  // blocs qui ouvrent une arrivée sont des composants clients.
  const profils = profilsOfferts();
  const today = new Date();

  const [personne, collectes, dernierePasse, derniereLecture, dernierComplet, dossiersVivants] =
    await Promise.all([
      prisma.person.findUnique({
        where: { username },
        select: {
          id: true,
          username: true,
          fullname: true,
          primaryEmail: true,
          communicationEmail: true,
          githubLogin: true,
          missionEnd: true,
          source: true,
          usernameFabricated: true,
          attachment: true,
          startups: true,
          scopeOverride: {
            select: { decision: true, reason: true, createdBy: true, createdAt: true },
          },
          startupAssignments: {
            orderBy: [{ endedAt: "asc" }, { until: "desc" }],
            select: {
              id: true,
              startupGhid: true,
              until: true,
              reason: true,
              createdBy: true,
              createdAt: true,
              endedAt: true,
              endedBy: true,
            },
          },
          firstSeenAt: true,
          lastSeenAt: true,
          vanishedAt: true,
          identities: {
            orderBy: [{ provider: "asc" }, { handle: "asc" }],
            select: {
              id: true,
              provider: true,
              handle: true,
              externalId: true,
              matchMethod: true,
              lastSeenAt: true,
              vanishedAt: true,
              references: {
                where: { vanishedAt: null },
                orderBy: { resource: { label: "asc" } },
                select: {
                  id: true,
                  onOffboard: true,
                  resource: { select: { label: true, url: true } },
                },
              },
            },
          },
          findings: {
            orderBy: { openedAt: "desc" },
            select: {
              id: true,
              kind: true,
              dedupKey: true,
              severity: true,
              openedAt: true,
              closedAt: true,
              closeReason: true,
              closedBy: true,
              externalIdentity: { select: { provider: true, handle: true } },
            },
          },
        },
      }),
      prisma.syncRun.findMany({
        where: { capability: "list", status: { in: ["OK", "PARTIAL"] } },
        distinct: ["provider"],
        select: { provider: true },
      }),
      prisma.syncRun.findFirst({
        where: { provider: FOURNISSEUR_PERIMETRE },
        orderBy: { startedAt: "desc" },
        select: { error: true },
      }),
      dernierPassageAbouti(),
      // Le relevé contre lequel la collecte décide, et non le dernier passage tout
      // court : deux lectures de « la dernière fois qu'on a su » finiraient par ne plus
      // parler du même passage, et l'écran dirait alors autre chose que la règle qu'il
      // annonce.
      dernierPassageComplet(),
      // Filtrée par la relation plutôt que par l'identifiant de la personne, que cette
      // requête ne connaît pas encore : elle part en même temps que celle qui le lit.
      // Les deux sens, chacun annoncé par son propre motif : l'index unique partiel en
      // garantit au plus un par sens, jamais un seul pour les deux.
      prisma.accessCase.findMany({
        where: { person: { username }, state: { in: [...ETATS_VIVANTS] } },
        select: {
          id: true,
          kind: true,
          templateLabel: true,
          _count: { select: { plans: true } },
        },
      }),
    ]);

  if (!personne) {
    notFound();
  }

  // Dix-neuf startups : une lecture complète coûte moins qu'une requête par
  // rattachement, et sert à la fois le tableau et la liste de saisie.
  // Après la garde d'existence, et seulement là : une fiche sans geste ne paie aucun
  // recalcul, et il n'y a rien à calculer pour une personne qui n'existe pas.
  const [geste, confirmes, dernieresArrivees, modeles] = await Promise.all([
    gesteEnAttente(personne.id, personne.username, today),
    gestesConfirmes(personne.id, personne.username, today),
    profilsDesDernieresArrivees([personne.id]),
    modelesLibres(),
  ]);

  const startupsConnues = await prisma.startup.findMany({
    select: { ghid: true, name: true, currentPhase: true, phaseStart: true, vanishedAt: true },
    orderBy: { name: "asc" },
  });

  // `requireOperateur` a muré cette page, donc qui la lit est de l'équipe transverse.
  // Un geste n'a pas de porteur au sens d'un dossier : `pointerEtape` y range tout
  // opérateur sous `OPERATOR`, y compris sur sa propre fiche.
  const valideur: ActeurNomme = { username: operateur.username, role: "OPERATOR" };
  const declarant: Declarant = { role: "OPERATOR", operateur: true };

  const parGhid = new Map(startupsConnues.map((startup) => [startup.ghid, startup]));
  const phasesTerminales = new Set(reglesStartups.terminalPhases);

  const rattachementsEnCours = personne.startupAssignments.filter((rattachement) =>
    enCours(rattachement, today),
  );
  const rattachementsClos = personne.startupAssignments.filter(
    (rattachement) => !enCours(rattachement, today),
  );
  // Deux rattachements ouverts sur la même startup restent possibles, Prisma ne
  // sachant pas exprimer d'index unique partiel. On retient le plus lointain, celui
  // que retient aussi l'échéance effective : afficher l'autre ferait dire à la ligne
  // le contraire de la date en haut de page.
  const manuelParGhid = new Map<string, (typeof rattachementsEnCours)[number]>();
  for (const rattachement of rattachementsEnCours) {
    const connu = manuelParGhid.get(rattachement.startupGhid);
    if (!connu || rattachement.until > connu.until) {
      manuelParGhid.set(rattachement.startupGhid, rattachement);
    }
  }

  const lignesStartups = startupsEffectives(personne.startups, rattachementsEnCours, today)
    .map((ghid) => {
      const collectee = parGhid.get(ghid);
      const phase = collectee?.currentPhase ?? null;
      return {
        ghid,
        nom: collectee?.name ?? null,
        phase,
        phaseStart: collectee?.phaseStart ?? null,
        terminale: estPhaseTerminale(phase, phasesTerminales),
        connue: phase !== null,
        collectee: personne.startups.includes(ghid),
        manuel: manuelParGhid.get(ghid) ?? null,
      };
    })
    .sort((a, b) => (a.nom ?? a.ghid).localeCompare(b.nom ?? b.ghid, "fr"));

  const inconnues = lignesStartups.filter((ligne) => !ligne.connue).length;
  const toutesTerminees =
    lignesStartups.length > 0 && lignesStartups.every((ligne) => ligne.terminale);

  const echeance = echeanceEffective(personne.missionEnd, rattachementsEnCours, today);
  const prolongee =
    echeance !== null &&
    (personne.missionEnd === null || echeance.getTime() !== personne.missionEnd.getTime());

  const statut = statutDePersonne(
    { missionEnd: echeance, vanishedAt: personne.vanishedAt },
    today,
    thresholds,
  );

  const fraicheur = fraicheurDe(derniereLecture, today, thresholds.collectStaleHours);
  const nonRendue = nonRendueAuDernierPassage(personne, dernierComplet?.startedAt ?? null);
  // Adossé au même verdict et non lu seul : la trace nomme les fiches que ce passage a
  // retenues, et un passage dégradé peut avoir relu la sienne depuis sans devenir la
  // référence. Sans ce préalable, la fiche annoncerait un angle mort dont elle est
  // sortie.
  const sansReponse =
    nonRendue && fichesSansReponse(dernierComplet?.error).includes(personne.username);
  // Lu sur le dernier passage et non sur le dernier complet : c'est le passage qui
  // vient de ne pas renouveler le relevé qui sait depuis combien de temps il ne l'a
  // pas fait, et le relevé, lui, l'ignore par construction. Même source que la
  // fraîcheur juste au-dessus, qui lit déjà le dernier passage quel qu'ait été son
  // sort, et même angle mort le temps qu'une collecte tourne.
  const ageDuReleve = ageDuReleveDeLaTrace(dernierePasse?.error);
  const appartenance = appartenanceDeLaLigne(
    personne,
    new Map(startupsConnues.map((startup) => [startup.ghid, startup.currentPhase])),
    reglesStartups.terminalPhases,
    today,
  );
  const titre = libelleAppartenance(appartenance);
  const declaresLocaux = scope.local.map((entree) => entree.username);
  const editabilite = ficheEditable(personne, declaresLocaux);
  // On arrive de la vue d'édition, qui a refusé : le dire ici plutôt que de rendre
  // la fiche comme si de rien n'était.
  const refusALEdition = edition === "refusee" && !editabilite.editable ? editabilite.raison : null;
  const nonClos = personne.findings.filter((constat) => constat.closedAt === null);
  const precisions = await precisionsDesAccesEchus(nonClos.map(({ dedupKey }) => dedupKey));
  const ouverts = nonClos.map((constat) => ({
    id: constat.id,
    kind: constat.kind,
    dedupKey: constat.dedupKey,
    severity: constat.severity,
    compte: constat.externalIdentity
      ? {
          systeme: NOMMAGE.systeme(constat.externalIdentity.provider),
          handle: constat.externalIdentity.handle,
        }
      : null,
    precision: precisions.get(constat.dedupKey),
  }));
  const fermes = personne.findings.filter((constat) => constat.closedAt !== null);
  const systemesCollectes = collectes
    .map((collecte) => collecte.provider)
    .filter((provider) => provider !== FOURNISSEUR_PERIMETRE && lisLesComptes(provider))
    .map((provider) => NOMMAGE.systeme(provider))
    .sort((a, b) => a.localeCompare(b, "fr"));

  // Dit ici plutôt que laissé au départ : c'est sur cette fiche qu'on décide d'ouvrir un
  // dossier, et un compte qu'un plan n'ira pas couper doit se voir avant, pas au moment
  // où le plan surprend en ne le portant pas.
  const couverts = await toleranceDesComptes(personne.identities, today);
  const comptes = personne.identities.map((identite) => ({
    ...identite,
    tolere: tolerance(couverts, identite),
  }));
  const objets = objetsDeLaFiche(personne.identities);
  const acces = lignesDAcces((await lireLesAcces([personne.id])).get(personne.id) ?? [], NOMMAGE);

  // Un titre d'appartenance qui ne passe par aucune startup : la même exception que
  // celle du calcul des constats, sans quoi l'écran lèverait ici ce que la file
  // refuse de lever.
  const parEquipe = personne.attachment === "DECLARED" || personne.attachment === "BOTH";

  // Un dossier vivant sans plan est le reste d'une ouverture interrompue, que seul le
  // bouton d'ouverture reprend : un lien mènerait à un dossier dont l'annulation est la
  // seule issue. Les motifs et les boutons lisent donc le même filtre.
  const vivantAPlan = (sens: "ONBOARDING" | "OFFBOARDING") =>
    dossiersVivants.find((dossier) => dossier.kind === sens && dossier._count.plans > 0)?.id ??
    null;
  const departVivant = vivantAPlan("OFFBOARDING");
  const arriveeVivante = vivantAPlan("ONBOARDING");
  const modelesApplicables = modeles.filter(({ etapes }) => etapes > 0);
  // Tout départ vivant compte, même sans plan : c'est lui que le serveur refuse.
  const empechementModele = dossiersVivants.some(({ kind }) => kind === "OFFBOARDING")
    ? "Un départ est ouvert pour cette personne. Annulez-le ou menez-le à son terme."
    : modeles.length === 0
      ? "Aucun modèle libre n'existe. Créez-en un dans « Modèles »."
      : modelesApplicables.length === 0
        ? "Aucun modèle libre n'a d'étape. Remplissez-en un dans « Modèles »."
        : null;

  const motifs = motifsDAction({
    statut,
    seuils: thresholds,
    appartenance,
    libelleSansSurcharge: LIBELLE_APPARTENANCE[appartenance.sansSurcharge].libelle,
    ouverts,
    fraicheur,
    ageDuReleve,
    nonRendue,
    sansReponse,
    fermes,
    toutesStartupsTerminees: toutesTerminees,
    parEquipe,
    departVivant,
    arriveeVivante,
    dossiersLibres: dossiersVivants
      .filter(({ kind, _count }) => kind === "CUSTOM" && _count.plans > 0)
      .map(({ id, templateLabel }) => ({ id, nom: nomDuDossier("CUSTOM", templateLabel) })),
  });

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <Breadcrumb
        currentPageLabel={personne.fullname}
        homeLinkProps={{ href: "/" }}
        segments={[{ label: "Personnes suivies", linkProps: { href: "/personnes" } }]}
      />

      {refusALEdition ? (
        <Alert
          className={fr.cx("fr-mb-3w")}
          severity="warning"
          small
          description={`Cette fiche ne s'édite pas. ${RAISON_NON_EDITABLE[refusALEdition]}`}
        />
      ) : null}

      <div className={fr.cx("fr-grid-row", "fr-grid-row--top")}>
        <div className={fr.cx("fr-col-12", "fr-col-md-6")}>
          <h1 className={fr.cx("fr-mb-1v")}>{personne.fullname}</h1>
          <p className={fr.cx("fr-text--sm", "fr-mb-1w")}>{personne.username}</p>
          <Badge severity={SEVERITE_STATUT[statut]} noIcon>
            {LIBELLE_STATUT[statut]}
          </Badge>
          {STATUT_A_TRAITER[statut] ? null : (
            <p className={fr.cx("fr-text--sm", "fr-mt-1w", "fr-mb-0")}>
              {expliquerStatut(statut, thresholds)}
            </p>
          )}
        </div>
        <div className={fr.cx("fr-col-12", "fr-col-md-6")}>
          <ActionsDePage
            username={personne.username}
            editable={editabilite.editable}
            profils={profils}
            repris={dernieresArrivees.get(personne.id) ?? []}
            departVivant={departVivant}
            arriveeVivante={arriveeVivante}
            modeles={modelesApplicables.map(({ id, nom }) => ({ id, nom }))}
            startups={startupsConnues.map(({ ghid, name, vanishedAt }) => ({
              ghid,
              nom: name,
              disparue: vanishedAt !== null,
            }))}
            empechementModele={empechementModele}
            {...(editabilite.editable
              ? {}
              : { raisonNonEditable: RAISON_NON_EDITABLE[editabilite.raison] })}
            surcharge={
              appartenance.surcharge
                ? {
                    sens: appartenance.surcharge.sens,
                    par: appartenance.surcharge.par,
                    depuis: appartenance.surcharge.depuis.toISOString().slice(0, 10),
                    raison: appartenance.surcharge.raison,
                  }
                : null
            }
          />
        </div>
      </div>

      {/* Ce que l'outil existe pour éviter, c'est la recopie d'un identifiant vers
          les consoles tierces : autant que chaque fiche y mène directement. */}
      <p className={fr.cx("fr-mt-2w")}>
        <a
          className={fr.cx("fr-link", "fr-mr-3w")}
          href={`${env.ESPACE_MEMBRE_URL}/community/${encodeURIComponent(personne.username)}`}
          target="_blank"
          rel="noreferrer"
          title="Fiche espace-membre, nouvelle fenêtre"
        >
          Fiche espace-membre
        </a>
        <Link
          className={fr.cx("fr-link")}
          href={`/journal?personne=${encodeURIComponent(personne.username)}`}
        >
          Historique de cette personne
        </Link>
      </p>

      <CeQuiAppelleUneAction username={personne.username} motifs={motifs} profils={profils} />

      <section className={fr.cx("fr-mt-4w")}>
        <h2 className={fr.cx("fr-h5")}>Situation</h2>

        {/* Deux groupes plutôt qu'une grille de six : ce qui décide de
            l'appartenance d'un côté, ce par quoi on la joint de l'autre. Mêlés, ils
            se lisaient comme une seule liste sans hiérarchie. */}
        <h3 className={fr.cx("fr-text--xs", "fr-text--bold", "fr-mb-1w")}>
          Rattachement à l'incubateur
        </h3>
        <dl className={fr.cx("fr-grid-row", "fr-grid-row--gutters", "fr-mb-2w")}>
          <Champ libelle="Échéance">
            {echeance ? dateFr.format(echeance) : <Absent mention="aucune date de fin connue" />}
          </Champ>
          <Champ libelle="Appartenance">
            <Badge
              severity={
                appartenance.toutesStartupsTerminees
                  ? "warning"
                  : SEVERITE_APPARTENANCE[appartenance.motif]
              }
              small
              noIcon
            >
              {titre.libelle}
            </Badge>
          </Champ>
          <Champ libelle="Source">
            <Badge small noIcon>
              {SOURCE[personne.source]}
            </Badge>
          </Champ>
        </dl>

        <p className={fr.cx("fr-text--sm")}>{titre.precision}</p>

        {/* Une date affichée sans son motif serait une troisième vérité, entre ce que
            dit l'amont et ce qu'un opérateur a décidé. */}
        {prolongee ? (
          <p className={fr.cx("fr-text--sm")}>
            Sa fin de mission connue est{" "}
            {personne.missionEnd ? `le ${dateFr.format(personne.missionEnd)}` : "inexistante"}.
            L'échéance affichée vient d'un rattachement manuel à une startup.
          </p>
        ) : null}

        <hr className={fr.cx("fr-hr", "fr-mt-1w")} />

        <h3 className={fr.cx("fr-text--xs", "fr-text--bold", "fr-mb-1w")}>
          Contact et identifiants
        </h3>
        <dl className={fr.cx("fr-grid-row", "fr-grid-row--gutters")}>
          <Champ libelle="Adresse principale">
            {personne.primaryEmail ? (
              <a className={fr.cx("fr-link")} href={`mailto:${personne.primaryEmail}`}>
                {personne.primaryEmail}
              </a>
            ) : (
              <Absent />
            )}
          </Champ>
          <Champ libelle="Adresse de communication">
            {personne.communicationEmail ? (
              <a className={fr.cx("fr-link")} href={`mailto:${personne.communicationEmail}`}>
                {personne.communicationEmail}
              </a>
            ) : (
              <Absent />
            )}
          </Champ>
          <Champ libelle="Compte GitHub">
            {personne.githubLogin ? (
              <a
                className={fr.cx("fr-link")}
                href={`https://github.com/${personne.githubLogin}`}
                target="_blank"
                rel="noreferrer"
                title={`Compte GitHub de ${personne.githubLogin}, nouvelle fenêtre`}
              >
                {personne.githubLogin}
              </a>
            ) : (
              <Absent />
            )}
          </Champ>
        </dl>

        {appartenance.surcharge ? (
          <Alert
            className={fr.cx("fr-mt-2w")}
            severity={surchargeSuperflue(appartenance) ? "info" : "warning"}
            small
            description={
              <>
                <strong>
                  {appartenance.surcharge.sens === "EXCLUDE"
                    ? "Hors incubateur, forcé"
                    : "Dans l'incubateur, forcé"}
                </strong>{" "}
                Décidée par {appartenance.surcharge.par} le{" "}
                {dateFr.format(appartenance.surcharge.depuis)} : « {appartenance.surcharge.raison}{" "}
                ».{" "}
                {/* La précision du motif dit déjà ce qu'une décision emporte : ne
                    reste ici que ce qu'elle seule sait, qui l'a prise et quand, plus
                    l'invitation à la retirer le jour où elle ne sert plus. */}
                {surchargeSuperflue(appartenance)
                  ? "Ses rattachements actuels suffisent. Vous pouvez retirer cette décision, la collecte ne le fera pas."
                  : null}
              </>
            }
          />
        ) : null}
      </section>

      <SectionStartups
        personne={personne}
        lignes={lignesStartups}
        clos={rattachementsClos.map((rattachement) => ({
          ...rattachement,
          startup: parGhid.get(rattachement.startupGhid)?.name ?? rattachement.startupGhid,
        }))}
        startupsProposables={startupsConnues.map((startup) => ({
          ghid: startup.ghid,
          name: startup.name,
          disparue: startup.vanishedAt !== null,
        }))}
        toutesTerminees={toutesTerminees}
        parEquipe={parEquipe}
        inconnues={inconnues}
      />

      <PorteurDeRemises titre="h2">
        {geste ? (
          <SectionGeste
            geste={geste}
            nomDuSysteme={connecteur(geste.systeme)?.contract.label ?? geste.systeme}
            declarant={declarant}
            valideur={valideur}
          />
        ) : null}

        {confirmes.enCours.map((enCours) => (
          <SectionGesteEnCours
            key={enCours.planId}
            geste={enCours}
            nomDuSysteme={connecteur(enCours.systeme)?.contract.label ?? enCours.systeme}
            declarant={declarant}
            valideur={valideur}
            simulation={!env.ACTIONS_ENABLED}
          />
        ))}
      </PorteurDeRemises>

      <SectionComptesExternes
        comptes={comptes}
        systemesCollectes={systemesCollectes}
        nomDuSysteme={NOMMAGE.systeme}
      />

      <SectionAcces lignes={acces} />

      <SectionObjetsPossedes objets={objets} nomDuSysteme={NOMMAGE.systeme} />

      {fermes.length > 0 ? (
        <Accordion
          className={fr.cx("fr-mt-4w")}
          titleAs="h2"
          label={`Constats fermés (${fermes.length})`}
        >
          <TableCustom
            compact
            header={[
              { children: "Constat" },
              { children: "Ouvert le" },
              { children: "Fermé le" },
              { children: "Raison" },
            ]}
            body={fermes.map((constat) => {
              const libelle = LIBELLE_CONSTAT[constat.kind as ConstatKind];
              return [
                { children: libelle?.titre ?? constat.kind },
                { children: dateFr.format(constat.openedAt) },
                { children: constat.closedAt ? dateFr.format(constat.closedAt) : <Absent /> },
                {
                  children: constat.closeReason ?? <Absent mention="réconcilié par une collecte" />,
                },
              ];
            })}
          />
        </Accordion>
      ) : null}

      {confirmes.soldes.length > 0 ? (
        <GestesSoldes
          gestes={confirmes.soldes}
          nomDuSysteme={(cle) => connecteur(cle)?.contract.label ?? cle}
        />
      ) : null}

      <p className={fr.cx("fr-text--sm", "fr-mt-4w")}>
        Observée du {dateFr.format(personne.firstSeenAt)} au {dateFr.format(personne.lastSeenAt)},{" "}
        {personne.vanishedAt
          ? `sortie du référentiel des personnes le ${dateFr.format(personne.vanishedAt)}`
          : "toujours présente"}
        .
      </p>
    </main>
  );
}
