import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Badge } from "@codegouvfr/react-dsfr/Badge";
import { Breadcrumb } from "@codegouvfr/react-dsfr/Breadcrumb";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Tier } from "@/core/connector";
import {
  type ActeurNomme,
  type Declarant,
  dossierVivant,
  ETATS_VIVANTS,
  type EtatEtape,
  type EtatPlan,
  type EtatValidation,
  estSoldee,
  peutAnnuler,
  peutClore,
  planPointable,
  roleSurDossier,
} from "@/core/dossier";
import { ISSUE_DOSSIER, peutExecuter } from "@/core/execution";
import { LIBELLE_DOSSIER, nomDuDossier } from "@/core/libelle-dossier";
import {
  ecartDeModele,
  echeanceDEtape,
  lireConsignes,
  lireProprietaire,
  type OrigineFigee,
  origineFigeeSchema,
  rangerParEcheance,
  type SaisieAttendue,
  saisieAAfficher,
} from "@/core/modele-plan";
import { etatDuCanal, participationVivante } from "@/core/participation";
import { masseDuPlan, type OrigineEtape, peremptionDuPlan, type RaisonDEcart } from "@/core/plan";
import { jourMetier } from "@/core/statut";
import { profilsDeLaPolitique } from "@/lib/arrivee";
import { prisma } from "@/lib/db";
import { calculerPlan, lecturesConfirmees, modeleDuDossier, modeleSupprime } from "@/lib/dossier";
import { env } from "@/lib/env";
import { departOuvertSur } from "@/lib/geste";
import { policy } from "@/lib/policy";
import { requireOperateur } from "@/lib/session";
import { dateFr, dateLocale } from "@/ui/dates";
import { DateDArrivee } from "./DateDArrivee";
import { type EtapeFigee, EtapeOperateur, type SuiviDEtape } from "./EtapeOperateur";
import { echeancesDuPlan, Lancement } from "./Lancement";
import { type DroitAffiche, Participations } from "./Participations";
import { BoutonAnnuler, BoutonClore, BoutonConfirmer, BoutonRecalculer } from "./Pointage";
import { PorteurDeRemises } from "./PorteurDeRemises";
import { tiersDuJour, voieLisible, voiesDuJour } from "./voie";

export const dynamic = "force-dynamic";

const ECART: Record<RaisonDEcart, string> = {
  doublon: "déjà demandée plus haut",
  "doublon-sans-controle": "déjà demandée plus haut, sans son second regard",
  "non-autorise": "non autorisée sur ce compte",
  "saisie-illisible": "saisie attendue illisible",
  "acces-illisible": "accès attendu illisible",
  tolere: "tolérée",
};

const PREFIXE_STARTUP = "modele:startup:";
const PREFIXE_PROFIL = "modele:profil:";

/** Nommer un propriétaire de modèle : les startups par ghid, les profils par clé. */
interface Noms {
  startups: ReadonlyMap<string, string>;
  profils: ReadonlyMap<string, string>;
}

function origineLisible(origine: OrigineEtape, noms: Noms): string {
  if (origine === "connecteur") {
    return "un système couvert";
  }
  if (origine === "modele:incubateur") {
    return "le modèle de l'incubateur";
  }
  if (origine.startsWith(PREFIXE_PROFIL)) {
    const cle = origine.slice(PREFIXE_PROFIL.length);
    return `le modèle du profil « ${noms.profils.get(cle) ?? cle} »`;
  }
  const ghid = origine.slice(PREFIXE_STARTUP.length);
  return `le modèle de la startup ${noms.startups.get(ghid) ?? ghid}`;
}

/**
 * Une étape déclarée se reconnaît à son origine gelée, jamais à son `systemKey` : la
 * constante réservée d'un modèle est un détail de remplissage, la colonne est la
 * décision.
 *
 * Une origine illisible ne peut venir que d'une écriture faite hors de cet outil.
 * L'étape passe alors pour une étape de connecteur plutôt que de faire tomber le
 * dossier : elle reste lisible, et le pointage, lui, la refuse en le disant.
 */
function origineFigee(valeur: unknown): OrigineFigee | null {
  const origine = origineFigeeSchema.safeParse(valeur);
  return origine.success ? origine.data : null;
}

interface LigneDEtape {
  etape: EtapeFigee;
  origine: OrigineFigee | null;
  saisie: SaisieAttendue | null;
  suivi: SuiviDEtape;
  echeance: Date | null;
}

interface GroupeDEtapes {
  /** Le ghid de la startup, la clé de l'incubateur, ou rien pour un connecteur. */
  proprietaire: string | null;
  /** Rang de sa première étape, pour que la numérotation continue d'un groupe à l'autre. */
  premier: number;
  lignes: LigneDEtape[];
}

/**
 * Les étapes réunies par ce qui les a demandées, dans leur ordre de lecture.
 *
 * Le regroupement suit l'ordre figé et ne le réarrange pas : c'est l'assemblage qui a
 * décidé du rang, l'incubateur d'abord, puis les profils par clé, les startups
 * par ghid et les connecteurs. Un groupe se ferme dès que l'origine change, plutôt que de rassembler
 * ce qui ne se suit pas : la numérotation d'un groupe part du rang de sa première
 * étape, et rassembler mentirait dessus.
 *
 * Les échéances trient à l'intérieur d'un groupe seulement, pour la même raison.
 */
function grouperParOrigine(lignes: readonly LigneDEtape[]): GroupeDEtapes[] {
  const groupes: GroupeDEtapes[] = [];

  lignes.forEach((ligne, rang) => {
    const proprietaire = ligne.origine?.owner ?? null;
    const courant = groupes.at(-1);

    if (courant && courant.proprietaire === proprietaire) {
      courant.lignes.push(ligne);
      return;
    }

    groupes.push({ proprietaire, premier: rang, lignes: [ligne] });
  });

  return groupes.map((groupe) => ({ ...groupe, lignes: rangerParEcheance(groupe.lignes) }));
}

/**
 * Le titre d'un groupe. Il nomme celui qui demande, jamais le mécanisme qui a produit
 * l'étape : ce que le lecteur a besoin de savoir est à qui s'adresser quand une ligne
 * ne lui parle pas.
 */
function titreDuGroupe(proprietaire: string | null, noms: Noms) {
  if (proprietaire === null) {
    return "Sur les systèmes couverts";
  }

  const lu = lireProprietaire(proprietaire);
  switch (lu.type) {
    case "incubateur":
      return "Demandé par l'incubateur";
    case "profil":
      return `Demandé par le profil « ${noms.profils.get(lu.cle) ?? lu.cle} »`;
    case "startup":
      return `Demandé par la startup ${noms.startups.get(lu.ghid) ?? lu.ghid}`;
  }
}

/**
 * Ce que les restantes attendent d'un contrôle, dit relativement à leur nombre.
 *
 * « L'une d'elles » sous une seule étape restante se lit comme une faute, et c'est le
 * cas le plus fréquent en fin de dossier : quand l'attente est la totalité des
 * restantes, la phrase le dit plutôt que d'en désigner une partie.
 *
 * Muette sur ce qui a été déclaré, et il faut qu'elle le reste : elle compte des
 * étapes qu'elle ne lit pas une par une, et une étape écartée attend ce même regard
 * sans que personne ait déclaré le geste fait.
 */
function attenteDeControle(enAttente: number, restantes: number): string {
  if (enAttente === 0) {
    return "";
  }

  let sujet: string;
  if (enAttente === restantes) {
    sujet = enAttente === 1 ? "Elle attend" : "Toutes attendent";
  } else if (enAttente === 1) {
    sujet = "L'une d'elles attend";
  } else {
    sujet = `${enAttente} d'entre elles attendent`;
  }

  return ` ${sujet} un second regard.`;
}

/**
 * Une étape figée telle qu'un opérateur la lit : le tronc commun, plus tout ce qui ne
 * regarde que l'équipe transverse.
 *
 * Ce qui s'ajoute ici passe par les emplacements du composant partagé, jamais par un
 * champ de plus sur lui : c'est ce qui garantit qu'aucun de ces ajouts n'atteindra la
 * route d'un participant sans qu'on l'ait décidé.
 */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  await requireOperateur();

  const { id } = await params;
  const dossier = await prisma.accessCase.findUnique({
    where: { id },
    select: { kind: true, templateLabel: true, person: { select: { fullname: true } } },
  });

  return {
    title: dossier
      ? `${nomDuDossier(dossier.kind, dossier.templateLabel)} de ${dossier.person.fullname}`
      : "Dossier introuvable",
  };
}

async function nomsDuMouvement({
  leftStartup,
  joinedStartup,
}: {
  leftStartup: string | null;
  joinedStartup: string | null;
}): Promise<{ quittee: string | null; rejointe: string | null }> {
  const ghids = [leftStartup, joinedStartup].filter((ghid) => ghid !== null);
  if (ghids.length === 0) {
    return { quittee: null, rejointe: null };
  }

  const startups = await prisma.startup.findMany({
    where: { ghid: { in: ghids } },
    select: { ghid: true, name: true },
  });
  const nommer = (ghid: string | null) =>
    startups.find((startup) => startup.ghid === ghid)?.name ?? ghid;

  return { quittee: nommer(leftStartup), rejointe: nommer(joinedStartup) };
}

export default async function DossierPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const operateur = await requireOperateur();
  const { id } = await params;
  const { deja } = await searchParams;

  const dossier = await prisma.accessCase.findUnique({
    where: { id },
    select: {
      id: true,
      kind: true,
      state: true,
      cancelledReason: true,
      effectiveDate: true,
      firstSignalAt: true,
      profileKeys: true,
      templateId: true,
      templateLabel: true,
      leftStartup: true,
      choices: true,
      joinedStartup: true,
      person: { select: { id: true, username: true, fullname: true } },
      // Les révoqués restent au journal et n'ont plus rien à dire ici : la liste
      // montre ce qui ouvre, pas ce qui a ouvert.
      participations: {
        where: { revokedAt: null },
        orderBy: { expiresAt: "asc" },
        select: {
          id: true,
          personId: true,
          reason: true,
          channelEmail: true,
          grantedBy: true,
          expiresAt: true,
          revokedAt: true,
          person: {
            select: {
              username: true,
              fullname: true,
              source: true,
              usernameFabricated: true,
              communicationEmail: true,
            },
          },
        },
      },
      _count: { select: { plans: { where: { confirmedAt: { not: null } } } } },
      plans: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: {
          id: true,
          state: true,
          planDigest: true,
          expiresAt: true,
          createdAt: true,
          createdBy: true,
          confirmedBy: true,
          confirmedAt: true,
          confirmedReads: true,
          steps: {
            // Le rang de lecture figé à la création, et non plus un tri alphabétique :
            // l'ordre d'un plan est une décision de l'assemblage, que l'écran restitue.
            // Départagé quand même : les étapes figées avant que ce rang n'existe valent
            // toutes zéro, et sans second critère leur ordre changerait à chaque pointage.
            orderBy: [{ ordre: "asc" }, { systemKey: "asc" }, { label: "asc" }, { id: "asc" }],
            select: {
              id: true,
              ordre: true,
              systemKey: true,
              tier: true,
              label: true,
              capability: true,
              idempotencyKey: true,
              riskLevel: true,
              state: true,
              validation: true,
              expectedActor: true,
              validationBy: true,
              declaredBy: true,
              validatedBy: true,
              validatedAt: true,
              validationNote: true,
              manual: true,
              template: true,
              params: true,
              reponse: true,
              lastError: true,
              executedAt: true,
              grantExpiresAt: true,
            },
          },
        },
      },
    },
  });

  if (!dossier) {
    notFound();
  }

  const mots = LIBELLE_DOSSIER[dossier.kind];
  const nom = nomDuDossier(dossier.kind, dossier.templateLabel);
  const maintenant = new Date();
  const plan = dossier.plans[0];
  const annule = dossier.state === "CANCELLED";
  const vivant = dossierVivant(dossier.state);
  const supprime = modeleSupprime(dossier);
  const [departOuvert, dossiersLibres, startupsDuMouvement] = await Promise.all([
    dossier.kind === "CUSTOM" && vivant ? departOuvertSur(dossier.person.id) : false,
    dossier.kind === "OFFBOARDING" && vivant
      ? prisma.accessCase.findMany({
          where: {
            personId: dossier.person.id,
            kind: "CUSTOM",
            state: { in: [...ETATS_VIVANTS] },
          },
          orderBy: { firstSignalAt: "asc" },
          select: { id: true, templateLabel: true },
        })
      : [],
    nomsDuMouvement(dossier),
  ]);

  // Recalculé à l'affichage et comparé à ce qui est figé : c'est la seule façon de
  // savoir qu'une collecte est passée depuis. Le plan affiché reste celui qui a été
  // enregistré, jamais le recalcul.
  //
  // Sauf sur un dossier annulé : rien ne s'y compare plus, et sonder les connecteurs
  // pour afficher une dérive sans issue serait un appel sortant pour rien.
  //
  // Les profils du dossier lui sont passés, ceux que le dossier porte et non ceux
  // qu'un formulaire redirait : sans eux, le recalcul d'une arrivée ne porterait
  // aucune de ses étapes d'octroi, et le plan se déclarerait obsolète tout seul.
  const profils = profilsDeLaPolitique(dossier.profileKeys);
  const actuel =
    annule || supprime
      ? null
      : await calculerPlan(
          dossier.kind,
          dossier.person.id,
          dossier.person.username,
          maintenant,
          profils,
          // Le même instant que l'exécution, sans quoi l'écran annoncerait une dérive que
          // le lancement ne verrait pas, sur chaque plan confirmé dès la première
          // tolérance posée.
          plan?.confirmedAt ?? undefined,
          lecturesConfirmees(plan?.confirmedReads),
          modeleDuDossier(dossier),
        );

  // Sans modèle, rien ne se recalcule et le plan figé vaut toujours : seule sa date
  // de validité l'arrête encore.
  const etat =
    plan && !annule
      ? peremptionDuPlan(plan, actuel?.empreinte ?? plan.planDigest, maintenant)
      : null;
  const clos = dossier.state === "DONE";
  const brouillon = !annule && plan?.state === "DRAFT";
  const remplace = plan?.state === "EXPIRED" || plan?.state === "STALE";
  // Un plan dont quelqu'un répond : la dérive le concerne aussi, faute de quoi elle
  // ne se disait qu'aux brouillons et un plan confirmé restait muet sur ce que la
  // collecte a démenti depuis. Pas sur un dossier clos en revanche : ce que la
  // collecte y dément, c'est le plan mené à son terme, et l'annoncer en avertissement
  // donnerait le résultat recherché pour un incident.
  const confirme =
    plan !== undefined && !annule && !clos && !brouillon && !remplace && plan.state !== "CANCELLED";
  // Adossé à la garde plutôt que recopié : l'écran connaissait la règle de son côté,
  // et c'est cet écart qui a muré le dossier le jour où une étape a échoué.
  const pointable = plan !== undefined && !annule && planPointable(plan.state).possible;
  const recalculable = !supprime && (brouillon || (confirme && pointable));
  const restantes =
    plan?.steps.filter(
      (etape) =>
        !estSoldee({
          etat: etape.state as EtatEtape,
          validation: etape.validation as EtatValidation,
        }),
    ).length ?? 0;
  // Comptées à part parce qu'elles ne se lisent pas comme les autres restantes : rien
  // n'y reste à faire, quelqu'un a déjà déclaré quelque chose, et c'est le contrôle
  // qui manque. Sans ce décompte, l'écran dirait « à faire » d'une étape déclarée.
  // Ce qui a été déclaré n'est pas lu ici : une étape écartée attend ce regard comme
  // une étape donnée pour faite, et le décompte ne les distingue pas.
  const enAttenteDeControle =
    plan?.steps.filter((etape) => etape.validation === "AWAITING").length ?? 0;

  // Le porteur passe avant l'opérateur : sans cette priorité, quelqu'un validerait ses
  // propres cases sur son propre dossier.
  const valideur: ActeurNomme = {
    username: operateur.username,
    role: roleSurDossier(operateur.username, { porteur: dossier.person.username }, true),
  };

  // Ce que le rôle tait : `requireOperateur` a muré la page avant, donc qui la lit est
  // de l'équipe transverse même quand le dossier affiché est le sien. Le pointage s'y
  // adosse, la validation non.
  const declarant: Declarant = { role: valideur.role, operateur: true };

  // Sur les étapes figées, qui sont celles dont l'écran parle. La boucle, elle,
  // recalcule : d'où l'écart que `voieLisible` dit ligne à ligne.
  const voies = await voiesDuJour(plan?.steps ?? []);

  const tiers = plan ? tiersDuJour(plan.id, actuel) : new Map<string, string>();

  // L'encart de dérive ou de péremption dit déjà « il ne partira pas » : laisser le
  // lancement monté sous cette phrase offrirait un bouton que le serveur refuse.
  const executable =
    plan !== undefined &&
    !annule &&
    !departOuvert &&
    peutExecuter(plan.state).possible &&
    !etat?.obsolete &&
    !etat?.perime;
  const simulation = !env.ACTIONS_ENABLED;

  // Mesurée sur le plan recalculé, comme la boucle le fait, et sur toutes ses étapes et
  // non sur les seules restantes : la masse est une propriété du plan, et la compter au
  // fil des reprises laisserait un plan anormalement gros partir en deux fois.
  const masse = executable
    ? masseDuPlan(
        actuel?.etapes.map(({ etape }) => etape) ??
          plan.steps.map(({ tier }) => ({ tier: tier as Tier })),
        policy().thresholds.maxPlanSteps,
      )
    : null;

  const echeances = echeancesDuPlan(plan?.steps ?? []);

  const aujourdhui = jourMetier(maintenant);
  const lignes: LigneDEtape[] = (plan?.steps ?? []).map((etape) => {
    const consignes = lireConsignes(etape);
    const echeance = echeanceDEtape(dossier.effectiveDate, consignes.delai);
    const aFaire =
      vivant &&
      !remplace &&
      !estSoldee({
        etat: etape.state as EtatEtape,
        validation: etape.validation as EtatValidation,
      });

    return {
      etape,
      origine: origineFigee(etape.template),
      saisie: saisieAAfficher(etape),
      echeance,
      suivi: {
        consignes,
        echeance,
        enRetard: aFaire && echeance !== null && echeance.getTime() < aujourdhui,
      },
    };
  });
  const groupes = grouperParOrigine(lignes);

  // Les modèles ne portent que des ghid, sans clé étrangère vers les startups :
  // afficher le ghid brut au-dessus d'une liste d'étapes, ou sous une étape écartée,
  // ferait chercher qui demande quoi. Les deux listes puisent au même endroit, sans
  // quoi la même startup serait nommée ici et réduite à son ghid là. Un ghid qu'aucune
  // startup ne porte reste affiché tel quel, faute de mieux.
  const proprietaires = [
    ...new Set([
      ...lignes.flatMap(({ origine }) =>
        origine && lireProprietaire(origine.owner).type === "startup" ? [origine.owner] : [],
      ),
      ...(actuel?.ecartees ?? []).flatMap(({ origine }) =>
        origine.startsWith(PREFIXE_STARTUP) ? [origine.slice(PREFIXE_STARTUP.length)] : [],
      ),
    ]),
  ];
  const nomsDeStartup = new Map(
    proprietaires.length === 0
      ? []
      : (
          await prisma.startup.findMany({
            where: { ghid: { in: proprietaires } },
            select: { ghid: true, name: true },
          })
        ).map((startup) => [startup.ghid, startup.name] as const),
  );

  const politique = policy();
  const noms: Noms = {
    startups: nomsDeStartup,
    profils: new Map(politique.profiles.map(({ key, label }) => [key, label] as const)),
  };
  const nomsDesProfils = [
    ...profils.profils.map(({ label }) => `« ${label} »`),
    ...profils.inconnus.map((cle) => `« ${cle} » (que la politique ne déclare plus)`),
  ];
  const declaresLocaux = politique.scope.local.map((entree) => entree.username);
  const droits: DroitAffiche[] = dossier.participations
    // Un droit périmé n'ouvre plus rien : il reste en base comme trace, et la mort d'un
    // droit se déduit plutôt qu'elle ne s'écrit.
    .filter((droit) => participationVivante(droit, dossier.state, maintenant))
    .map((droit) => {
      const canal = etatDuCanal(
        droit.person,
        droit.channelEmail,
        declaresLocaux,
        politique.mail.domainsLostOnDeparture,
        { sens: dossier.kind, concerne: dossier.person.id, beneficiaire: droit.personId },
      );
      return {
        id: droit.id,
        username: droit.person.username,
        nom: droit.person.fullname,
        motif: droit.reason,
        echeance: dateLocale.format(droit.expiresAt),
        octroyePar: droit.grantedBy,
        canal: canal.vivant
          ? { adresse: canal.adresse, certain: canal.origine === "OCTROI" }
          : null,
        menace: canal.vivant && canal.menace,
        identifiantFabrique: droit.person.usernameFabricated,
      };
    });

  // Comparé au calcul du jour, et seulement pour le dire : un plan figé ne se
  // rattrape pas tout seul, et un rattachement postérieur ne doit pas le changer.
  const ecart =
    plan && actuel
      ? ecartDeModele(
          plan.steps,
          actuel.etapes.map(({ etape }) => etape),
        )
      : null;

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <Breadcrumb
        currentPageLabel={`${nom} de ${dossier.person.fullname}`}
        homeLinkProps={{ href: "/" }}
        segments={[{ label: "Dossiers", linkProps: { href: "/dossiers" } }]}
      />

      <h1 className={fr.cx("fr-mb-1v")}>
        {nom} de {dossier.person.fullname}{" "}
        {clos ? (
          <Badge severity="success" noIcon>
            dossier clos
          </Badge>
        ) : null}
        {annule ? (
          <Badge severity="info" noIcon>
            {mots.annule}
          </Badge>
        ) : null}
      </h1>
      <p className={fr.cx("fr-text--sm")}>
        <Link href={`/personnes/${dossier.person.username}`}>{dossier.person.username}</Link>
        {", ouvert le "}
        {dateLocale.format(dossier.firstSignalAt)}
        {dossier.effectiveDate
          ? `, ${mots.dateDEffet} ${dateFr.format(dossier.effectiveDate)}`
          : ""}
        {nomsDesProfils.length > 0
          ? `, profil${nomsDesProfils.length > 1 ? "s" : ""} ${nomsDesProfils.join(", ")}`
          : ""}
        {startupsDuMouvement.quittee ? `, quitte ${startupsDuMouvement.quittee}` : ""}
        {startupsDuMouvement.rejointe ? `, rejoint ${startupsDuMouvement.rejointe}` : ""}
      </p>

      {dossier.kind === "ONBOARDING" && vivant ? (
        <DateDArrivee
          dossierId={dossier.id}
          date={dossier.effectiveDate?.toISOString().slice(0, 10) ?? ""}
        />
      ) : null}

      {deja ? (
        <Alert severity="info" className={fr.cx("fr-mt-3w")} small description={mots.dejaOuvert} />
      ) : null}

      {/* Rien à cocher sur un dossier annulé ou clos : la dire quand même ferait
          promettre un geste que l'écran n'offre plus. */}
      {annule || clos ? null : (
        <Alert severity="info" className={fr.cx("fr-my-3w")} small description={mots.cocher} />
      )}

      {supprime && vivant ? (
        <Alert
          as="h2"
          severity="warning"
          className={fr.cx("fr-mb-3w")}
          title="Modèle supprimé"
          description={
            confirme
              ? etat?.perime
                ? "Ce plan ne se calcule plus et ne peut plus partir. Pointez les étapes restantes, puis clôturez le dossier."
                : `Ce plan ne se recalcule plus. Il reste utilisable jusqu'au ${dateLocale.format(plan.expiresAt)}.`
              : "Ce plan ne se calcule plus et ne peut plus partir. Annulez le dossier, puis appliquez un autre modèle."
          }
        />
      ) : null}

      {departOuvert ? (
        <Alert
          as="h2"
          severity="warning"
          className={fr.cx("fr-mb-3w")}
          title="Départ en cours"
          description="Tant que le départ de cette personne est ouvert, ce plan ne se confirme pas et ne s'exécute pas."
        />
      ) : null}

      {dossiersLibres.length > 0 ? (
        <Alert
          as="h2"
          severity="warning"
          className={fr.cx("fr-mb-3w")}
          title="Autres dossiers ouverts"
          description={
            <>
              <p className={fr.cx("fr-mb-1w")}>
                Ils ne se confirment ni ne s'exécutent pendant ce départ. Annulez ceux qui n'ont
                plus lieu d'être.
              </p>
              <ul className={fr.cx("fr-mb-0")}>
                {dossiersLibres.map((libre) => (
                  <li key={libre.id}>
                    <Link href={`/dossiers/${libre.id}`}>
                      {nomDuDossier("CUSTOM", libre.templateLabel)}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          }
        />
      ) : null}

      {etat?.obsolete && (brouillon || confirme) ? (
        <Alert
          as="h2"
          severity="warning"
          className={fr.cx("fr-mb-3w")}
          title="Ce plan ne décrit plus la situation"
          description={
            brouillon ? (
              <>
                <p className={fr.cx("fr-mb-1w")}>{mots.derive}</p>
                {plan ? <BoutonRecalculer planId={plan.id} /> : null}
              </>
            ) : (
              <>
                <p className={fr.cx("fr-mb-1w")}>
                  {recalculable
                    ? `Il ne partira pas. ${ISSUE_DOSSIER}`
                    : "Toutes ses étapes sont traitées. Il ne se recalcule plus."}
                </p>
                {ecart && ecart.manquantes.length > 0 ? (
                  <>
                    <p className={fr.cx("fr-mb-1v")}>
                      {mots.ecart} {ecart.manquantes.length} étape
                      {ecart.manquantes.length > 1
                        ? "s déclarées n'y figurent"
                        : " déclarée n'y figure"}{" "}
                      pas.
                    </p>
                    <ul className={fr.cx("fr-mb-1w")}>
                      {ecart.manquantes.map((etape) => (
                        <li key={etape.cle}>{etape.titre}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {ecart && ecart.retirees.length > 0 ? (
                  <p className={fr.cx("fr-mb-1w")}>
                    {ecart.retirees.length} étape
                    {ecart.retirees.length > 1 ? "s de ce plan ne sont" : " de ce plan n'est"} plus
                    déclarée{ecart.retirees.length > 1 ? "s" : ""} par aucun modèle :{" "}
                    {ecart.retirees.map(({ titre }) => titre).join(", ")}.
                  </p>
                ) : null}
                {plan && recalculable ? <BoutonRecalculer planId={plan.id} /> : null}
              </>
            )
          }
        />
      ) : null}

      {etat?.perime && recalculable ? (
        <Alert
          as="h2"
          severity="warning"
          className={fr.cx("fr-mb-3w")}
          title="Ce plan a dépassé sa date de validité"
          description={
            <>
              <p className={fr.cx("fr-mb-1w")}>
                Il valait jusqu'au {dateLocale.format(plan?.expiresAt ?? maintenant)}. Ses constats
                datent d'avant.
              </p>
              {plan && !etat.obsolete ? (
                <>
                  {confirme ? (
                    <p className={fr.cx("fr-mb-1w")}>Il ne partira pas. {ISSUE_DOSSIER}</p>
                  ) : null}
                  <BoutonRecalculer planId={plan.id} />
                </>
              ) : (
                <p className={fr.cx("fr-mb-0")}>
                  Le recalcul est proposé plus haut, avec la dérive qui le motive.
                </p>
              )}
            </>
          }
        />
      ) : null}

      {actuel && actuel.nonConfirmes.length > 0 ? (
        <Alert
          as="h2"
          severity="warning"
          className={fr.cx("fr-mb-3w")}
          title="Des comptes restent à confirmer"
          description={
            <>
              <p className={fr.cx("fr-mb-1w")}>
                {actuel.nonConfirmes.join(", ")}. Ces comptes lui sont rattachés sur une
                ressemblance de nom. Aucune étape du plan ne les nomme.
              </p>
              <p className={fr.cx("fr-mb-0")}>
                <Link href="/comptes-isoles">
                  Confirmer ou détacher ces comptes pour qu'ils entrent dans un plan
                </Link>
              </p>
            </>
          }
        />
      ) : null}

      {actuel && actuel.refus.length > 0 ? (
        <Alert
          as="h2"
          severity="error"
          className={fr.cx("fr-mb-3w")}
          title="Ce plan ne peut pas être construit"
          description={
            <>
              <p className={fr.cx("fr-mb-1w")}>
                Un accès d'un profil appliqué ne s'applique pas en l'état. Tant que ces lignes ne
                sont pas corrigées, aucune étape n'est produite, et le recalcul refusera de la même
                façon.
              </p>
              <ul className={fr.cx("fr-mb-1w")}>
                {actuel.refus.map((refus) => (
                  <li key={`${refus.profil}:${refus.acces}:${refus.systeme}:${refus.motif}`}>
                    Profil « {refus.profil} », accès n°{refus.acces + 1} sur {refus.systeme} :{" "}
                    {refus.motif}
                  </li>
                ))}
              </ul>
              <p className={fr.cx("fr-mb-0")}>
                Cela se corrige dans le fichier de politique, sous <code>profiles</code>. Le serveur
                doit redémarrer pour que la correction se voie ici.
              </p>
            </>
          }
        />
      ) : null}

      {actuel && actuel.sansConnecteur.length > 0 ? (
        <Alert
          as="h2"
          severity="warning"
          className={fr.cx("fr-mb-3w")}
          title="Des comptes sont hors des systèmes couverts"
          description={`${actuel.sansConnecteur.join(", ")}. Ces accès sont à traiter hors de l'outil.`}
        />
      ) : null}

      {annule ? (
        <Alert
          as="h2"
          severity="info"
          className={fr.cx("fr-mb-3w")}
          title={mots.annulationTitre}
          description={
            dossier.cancelledReason
              ? `${dossier.cancelledReason.replace(/[.!?]?$/, ".")} ${mots.annulationConsequence}`
              : mots.annulationConsequence
          }
        />
      ) : null}

      <h2 className={fr.cx("fr-h4")}>
        {annule
          ? "Étapes abandonnées"
          : remplace
            ? mots.propose
            : brouillon
              ? mots.aFaire
              : mots.restant}
      </h2>

      {!plan ? (
        <p>
          Aucun plan n'a été enregistré pour ce dossier.
          {annule || clos ? "" : mots.sansPlanIssue}
        </p>
      ) : plan.steps.length === 0 ? (
        <p>{mots.planVide}</p>
      ) : (
        <>
          {groupes.map((groupe) => (
            <section key={`${groupe.proprietaire ?? "connecteur"}:${groupe.premier}`}>
              {/* Un plan qui ne réunit qu'une origine n'a rien à distinguer : le titre
                  y répéterait ce que celui de la liste dit déjà. */}
              {groupes.length > 1 ? (
                <h3 className={fr.cx("fr-h6", "fr-mt-3w", "fr-mb-0")}>
                  {titreDuGroupe(groupe.proprietaire, noms)}
                </h3>
              ) : null}
              <ol className={fr.cx("fr-mt-2w")} start={groupe.premier + 1}>
                {groupe.lignes.map(({ etape, saisie, suivi }) => (
                  <EtapeOperateur
                    key={etape.id}
                    etape={etape}
                    saisie={saisie}
                    voie={voieLisible(
                      etape.tier,
                      tiers.get(etape.idempotencyKey),
                      voies.get(`${etape.systemKey}:${etape.capability}`),
                    )}
                    pointable={pointable}
                    etatPlan={plan.state as EtatPlan}
                    declarant={declarant}
                    valideur={valideur}
                    suivi={suivi}
                  />
                ))}
              </ol>
            </section>
          ))}

          {brouillon && !supprime && !departOuvert ? (
            <>
              <p className={fr.cx("fr-text--sm")}>
                En confirmant, vous répondez de cette liste. Elle ne changera plus, et chaque étape
                pourra être cochée.
              </p>
              <BoutonConfirmer planId={plan.id} />
            </>
          ) : null}

          {/* Sur l'état du plan, et non sur un décompte d'étapes : un plan `EXECUTING`
              porte par construction au moins une étape en attente, si bien que la
              condition d'avant ne pouvait jamais être vraie et qu'aucun dossier ne
              se cloturait. */}
          {pointable && restantes > 0 ? (
            <p className={fr.cx("fr-text--sm")}>
              {restantes} étape{restantes > 1 ? "s" : ""} restante{restantes > 1 ? "s" : ""}. Le
              dossier se clôt quand il n'en reste aucune.
              {attenteDeControle(enAttenteDeControle, restantes)}
            </p>
          ) : null}

          {plan.state === "PARTIALLY_EXECUTED" ? (
            <Alert
              as="h3"
              severity="warning"
              className={fr.cx("fr-mt-2w")}
              title={mots.echecTitre}
              description="Une étape au moins a échoué. Le dossier ne peut pas être clos tant qu'elle n'est pas reprise."
            />
          ) : null}
        </>
      )}

      <PorteurDeRemises titre="h2">
        {plan && masse ? (
          <Lancement
            planId={plan.id}
            masse={masse}
            simulation={simulation}
            echeances={echeances}
            niveau={2}
            priorite="primary"
          />
        ) : null}
      </PorteurDeRemises>

      {actuel && actuel.ecartees.length > 0 ? (
        <section className={fr.cx("fr-mt-4w")}>
          <h2 className={fr.cx("fr-h5")}>Étapes écartées par le calcul</h2>
          <p className={fr.cx("fr-text--sm")}>
            Si l'une d'elles compte, traitez-la hors de ce plan.
          </p>
          <ul>
            {actuel.ecartees.map((ecartee) => (
              <li key={`${ecartee.origine}:${ecartee.etape.idempotencyKey}`}>
                {ecartee.etape.label}{" "}
                <Badge severity="info" small noIcon>
                  {ECART[ecartee.raison]}
                </Badge>{" "}
                <span className={fr.cx("fr-text--sm")}>
                  ({origineLisible(ecartee.origine, noms)})
                </span>
                {ecartee.detail ? (
                  <span className={fr.cx("fr-text--sm")}> {ecartee.detail}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Participations
        dossierId={dossier.id}
        droits={droits}
        domainesMenaces={politique.mail.domainsLostOnDeparture}
        sens={dossier.kind}
        // Le refus du dossier veillé est celui de l'action, redit ici : un départ
        // soupçonné et pas décidé ne s'apprend à personne par un droit d'accès.
        ouvert={vivant && dossier.state !== "WATCH"}
      />

      {/* Hors du bloc des étapes, comme l'annulation : un plan qui n'en porte aucune
          est soldé par construction, et le bouton vivait dans une branche que ce
          cas-là n'atteint jamais. */}
      <BoutonClore
        dossierId={dossier.id}
        cloturable={
          peutClore(dossier.kind, dossier.state, plan?.state ?? null, plan?.steps.length ?? 0)
            .possible
        }
      />

      <BoutonAnnuler
        dossierId={dossier.id}
        sens={dossier.kind}
        etapes={plan?.steps.length ?? 0}
        annulable={
          peutAnnuler(dossier.state, plan?.state ?? null, dossier._count.plans > 0).possible
        }
      />

      {plan ? (
        <p className={fr.cx("fr-text--sm", "fr-mt-3w")}>
          Plan calculé le {dateLocale.format(plan.createdAt)} par {plan.createdBy}
          {plan.confirmedBy
            ? `, confirmé le ${dateLocale.format(plan.confirmedAt ?? maintenant)} par ${plan.confirmedBy}`
            : annule || remplace || etat?.perime || plan.state !== "DRAFT"
              ? ""
              : `, valable jusqu'au ${dateLocale.format(plan.expiresAt)}`}
          .
        </p>
      ) : null}
    </main>
  );
}
