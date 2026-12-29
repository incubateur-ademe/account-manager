import { catalogueDOctroi } from "@/connectors";
import {
  type AccesDEtape,
  AUCUN_CHOIX,
  accesAStocker,
  profilsDesEtapes,
} from "@/core/acces-modele";
import { type Acteur, combinaisonValide, ETATS_VIVANTS } from "@/core/dossier";
import { LIBELLE_ACTEUR } from "@/core/libelle-dossier";
import {
  CLE_INCUBATEUR,
  type ConsignesDEtape,
  cheminDuModele,
  cheminDuModeleLibre,
  cleDEtape,
  DELAI_MAXIMAL,
  delaiSchema,
  lienDEtapeSchema,
  lireProprietaire,
  type SaisieAttendue,
  saisieAttendueSchema,
} from "@/core/modele-plan";
import { verifierProfils } from "@/core/octroi";
import { Prisma } from "@/generated/prisma/client";
import type { RiskLevel, StepDirection } from "@/generated/prisma/enums";
import { actionTracee } from "@/lib/actions";
import { prisma } from "@/lib/db";
import { type LigneDEtape, type MomentSysteme, SELECTION_ETAPE } from "@/lib/modele-plan";

/**
 * Les écritures d'édition d'un modèle, séparées de sa lecture : chacune passe par
 * `actionTracee`, qui traverse la session et le cache de Next, et le calcul d'un plan
 * n'a rien à faire de tout cela.
 *
 * Aucune de ces fonctions ne vérifie la session par elle-même. L'action serveur qui
 * les appelle pose `requireOperateur()` avant sa première lecture en base, faute de
 * quoi une session hors de l'allowlist apprendrait ce qui existe avant d'être
 * refusée.
 */

/** Le moment, tel qu'une phrase adressée à un opérateur le nomme. */
const DU_MOMENT: Record<MomentSysteme, string> = {
  ONBOARDING: "d'arrivée",
  OFFBOARDING: "de départ",
};

/** Un modèle libre se désigne par son identifiant, un modèle système par son moment. */
export type ModeleVise = MomentSysteme | { libre: string };

interface ModeleLibre {
  id: string;
  nom: string;
  startupsPeuventCompleter: boolean;
}

/** Un modèle visé une fois lu : le libre porte son nom, dont le journal a besoin. */
type Vise = MomentSysteme | ModeleLibre;

const MODELE_DISPARU = "Ce modèle a été supprimé. Revenez à la liste des modèles.";

function estLibre(vise: Vise): vise is ModeleLibre {
  return typeof vise !== "string";
}

/**
 * Le refus d'une étape de startup que l'incubateur n'a pas admise. Une phrase et non
 * un code : elle nomme le modèle qui décide et dit les deux façons d'en sortir.
 */
function refusDeCompletion(vise: Vise): string {
  const [modele, page] = estLibre(vise)
    ? [`Le modèle « ${vise.nom} »`, "la page de ce modèle"]
    : [`Le modèle ${DU_MOMENT[vise]} de l'incubateur`, "le modèle de l'incubateur"];
  return `${modele} n'autorise pas les startups à le compléter. Ouvrez l'autorisation depuis ${page}, ou faites porter cette étape par ce modèle.`;
}

/**
 * Ce qu'une écriture d'édition rend. Un refus est une phrase destinée à l'écran, pas
 * une exception : ce qui est refusé ici l'est par une règle métier que l'opérateur
 * peut lever lui-même.
 */
export type ResultatDEcriture = { ok: true } | { ok: false; erreur: string };

const FAIT: ResultatDEcriture = { ok: true };

function refus(erreur: string): ResultatDEcriture {
  return { ok: false, erreur };
}

function cheminsDuModele(proprietaire: string, vise: Vise): string[] {
  const chemins = ["/modeles", cheminDuModele(proprietaire)];
  return estLibre(vise) ? [...chemins, cheminDuModeleLibre(vise.id)] : chemins;
}

function cible(proprietaire: string, vise: Vise): string {
  return estLibre(vise) ? `${proprietaire}:libre:${vise.id}` : `${proprietaire}:${vise}`;
}

function momentTrace(vise: Vise): Record<string, unknown> {
  return estLibre(vise) ? { moment: "CUSTOM", modele: vise.nom } : { moment: vise };
}

async function lireVise(vise: ModeleVise): Promise<Vise | null> {
  if (typeof vise === "string") {
    return vise;
  }

  const modele = await prisma.planTemplate.findFirst({
    where: { id: vise.libre, kind: "CUSTOM", extendsId: null },
    select: { id: true, label: true, startupsMayExtend: true },
  });
  return modele
    ? {
        id: modele.id,
        nom: modele.label ?? "",
        startupsPeuventCompleter: modele.startupsMayExtend,
      }
    : null;
}

function estCollision(erreur: unknown): boolean {
  return erreur instanceof Prisma.PrismaClientKnownRequestError && erreur.code === "P2002";
}

function ligneDuModele(proprietaire: string, vise: Vise) {
  if (!estLibre(vise)) {
    return { ownerKey: proprietaire, kind: vise };
  }
  return proprietaire === CLE_INCUBATEUR
    ? { id: vise.id }
    : { ownerKey: proprietaire, extendsId: vise.id };
}

async function modeleExistant(
  proprietaire: string,
  vise: Vise,
): Promise<{ id: string; startupsMayExtend: boolean } | null> {
  return prisma.planTemplate.findFirst({
    where: ligneDuModele(proprietaire, vise),
    select: { id: true, startupsMayExtend: true },
  });
}

/**
 * Le modèle d'un propriétaire pour un moment, créé s'il n'existe pas encore.
 *
 * La lecture avant création ne suffit pas, deux ajouts d'étape simultanés la passant
 * tous les deux : l'unicité du propriétaire par modèle tranche en base, et la course s'y
 * résout en rendant le modèle gagnant.
 *
 * Le rattrapage vit hors de la trace, comme sur le dossier : avalée dans l'écriture, la
 * collision laissait au journal une création réussie pour le perdant de la course, qui
 * n'a rien écrit.
 */
async function creerModele(proprietaire: string, vise: Vise): Promise<string> {
  const existant = await modeleExistant(proprietaire, vise);
  if (existant) {
    return existant.id;
  }

  try {
    return await actionTracee({
      action: "modele.creation",
      targetType: "modele",
      targetId: cible(proprietaire, vise),
      after: { proprietaire, ...momentTrace(vise) },
      revalider: cheminsDuModele(proprietaire, vise),
      ecrire: async () => {
        const cree = await prisma.planTemplate.create({
          data: estLibre(vise)
            ? { ownerKey: proprietaire, kind: "CUSTOM", extendsId: vise.id }
            : { ownerKey: proprietaire, kind: vise },
          select: { id: true },
        });
        return cree.id;
      },
    });
  } catch (erreur) {
    if (!estCollision(erreur)) {
      throw erreur;
    }

    // Sans modèle derrière, la collision ne vient pas d'une course, et l'avaler
    // rendrait un identifiant que rien ne porte.
    const gagnant = await modeleExistant(proprietaire, vise);
    if (!gagnant) {
      throw erreur;
    }

    return gagnant.id;
  }
}

/**
 * Ouvre ou referme le droit des startups de compléter un modèle.
 *
 * Refermer ne supprime rien : les étapes de startup restent en base et l'assemblage
 * les écarte avec leur raison. Rouvrir les rend à l'identique.
 */
export async function basculerAutorisation(
  modele: ModeleVise,
  autorise: boolean,
): Promise<ResultatDEcriture> {
  const vise = await lireVise(modele);
  if (!vise) {
    return refus(MODELE_DISPARU);
  }

  const avant = await modeleExistant(CLE_INCUBATEUR, vise);
  const id = avant?.id ?? (await creerModele(CLE_INCUBATEUR, vise));

  await actionTracee({
    action: "modele.autorisation",
    targetType: "modele",
    targetId: cible(CLE_INCUBATEUR, vise),
    before: { startupsPeuventCompleter: avant?.startupsMayExtend ?? false },
    after: { ...momentTrace(vise), startupsPeuventCompleter: autorise },
    revalider: cheminsDuModele(CLE_INCUBATEUR, vise),
    ecrire: async () => {
      await prisma.planTemplate.update({
        where: { id },
        data: { startupsMayExtend: autorise },
      });
    },
  });

  return FAIT;
}

/**
 * Crée un modèle libre, vide. Il ne s'applique à personne tant qu'aucune étape ne lui
 * est donnée.
 */
export async function creerModeleLibre(
  nomSaisi: string,
): Promise<{ ok: true; id: string } | { ok: false; erreur: string }> {
  const nom = nomSaisi.trim().replace(/\s+/g, " ");
  if (!nom) {
    return { ok: false, erreur: "Donnez un nom à ce modèle." };
  }

  const pris = {
    ok: false as const,
    erreur: `Un modèle s'appelle déjà « ${nom} ». Choisissez un autre nom.`,
  };
  const homonyme = await prisma.planTemplate.findFirst({
    where: { label: { equals: nom, mode: "insensitive" } },
    select: { id: true },
  });
  if (homonyme) {
    return pris;
  }

  try {
    const id = await actionTracee({
      action: "modele.creation",
      targetType: "modele",
      targetId: `${CLE_INCUBATEUR}:libre:${nom}`,
      after: { proprietaire: CLE_INCUBATEUR, moment: "CUSTOM", modele: nom },
      revalider: ["/modeles"],
      ecrire: async () => {
        const cree = await prisma.planTemplate.create({
          data: { ownerKey: CLE_INCUBATEUR, kind: "CUSTOM", label: nom },
          select: { id: true },
        });
        return cree.id;
      },
    });
    return { ok: true, id };
  } catch (erreur) {
    if (!estCollision(erreur)) {
      throw erreur;
    }
    return pris;
  }
}

/**
 * Supprime un modèle libre et tout ce qui le complète.
 *
 * Les dossiers qui l'ont appliqué gardent son nom et leur plan courant ; seul leur
 * recalcul leur est désormais refusé. Un dossier repris, dont le nouveau plan attend sa
 * confirmation, retient le modèle : il ne s'annule plus et ne se confirmerait plus, il
 * resterait donc ouvert sans issue. Le journal porte les étapes perdues, compléments
 * compris, parce qu'aucune autre trace ne les garde.
 */
export async function supprimerModeleLibre(modeleId: string): Promise<ResultatDEcriture> {
  const vise = await lireVise({ libre: modeleId });
  if (!vise || !estLibre(vise)) {
    return refus(MODELE_DISPARU);
  }

  const repris = await dossierRepris(vise.id);
  if (repris !== null) {
    return refus(
      `Le dossier de ${repris} a un plan recalculé qui attend sa confirmation. Confirmez-le, puis supprimez ce modèle.`,
    );
  }

  const lignes = await prisma.planTemplate.findMany({
    where: { OR: [{ id: vise.id }, { extendsId: vise.id }] },
    select: {
      ownerKey: true,
      steps: { select: SELECTION_ETAPE, orderBy: { position: "asc" } },
    },
  });

  await actionTracee({
    action: "modele.suppression",
    targetType: "modele",
    targetId: cible(CLE_INCUBATEUR, vise),
    before: {
      modele: vise.nom,
      startupsPeuventCompleter: vise.startupsPeuventCompleter,
      proprietaires: lignes.map((ligne) => ({
        proprietaire: ligne.ownerKey,
        etapes: ligne.steps.map(avantDeLEtape),
      })),
    },
    after: { modele: vise.nom },
    revalider: [
      cheminDuModeleLibre(vise.id),
      ...new Set(lignes.flatMap((ligne) => cheminsDuModele(ligne.ownerKey, vise))),
    ],
    ecrire: async () => {
      await prisma.planTemplate.deleteMany({ where: { id: vise.id } });
    },
  });

  return FAIT;
}

/** Le nom de la personne dont le dossier retient ce modèle, s'il y en a un. */
async function dossierRepris(modeleId: string): Promise<string | null> {
  const dossiers = await prisma.accessCase.findMany({
    where: {
      templateId: modeleId,
      state: { in: [...ETATS_VIVANTS] },
      plans: { some: { confirmedAt: { not: null } } },
    },
    select: {
      person: { select: { fullname: true } },
      plans: { select: { confirmedAt: true }, orderBy: { createdAt: "desc" }, take: 1 },
    },
  });

  return dossiers.find(({ plans }) => plans[0]?.confirmedAt === null)?.person.fullname ?? null;
}

/** Ce qu'un opérateur saisit pour une étape, avant qu'elle ne prenne une clé. */
export interface EtapeSaisie extends ConsignesDEtape {
  titre: string;
  critere: string;
  marcheASuivre: string | null;
  lien: string | null;
  risque: RiskLevel;
  acteur: Acteur;
  controleur: Acteur | null;
  saisie: SaisieAttendue | null;
  sens: StepDirection;
  /** L'accès que l'étape ouvre ou retire. Réservé aux étapes de l'incubateur d'un modèle libre. */
  acces: AccesDEtape | null;
  /** Ce qui rendra l'étape inutile. Reste sur le modèle, n'entre dans aucun plan. */
  remplaceePar: string | null;
}

interface EtapeValidee extends EtapeSaisie {
  cle: string;
}

/**
 * Vérifie une saisie et lui attache sa clé.
 *
 * `cleFigee` est la clé que la ligne porte déjà, et `null` à la création seulement :
 * une clé se dérive du titre une fois, à la naissance de l'étape, et plus jamais
 * ensuite. La recalculer à chaque réécriture ferait d'un titre corrigé une autre
 * étape, retirée du plan et rajoutée sous un autre nom pour un mot changé.
 */
function valider(valeurs: EtapeSaisie, cleFigee: string | null): EtapeValidee | ResultatDEcriture {
  const titre = valeurs.titre.trim();
  const critere = valeurs.critere.trim();
  const cle = cleFigee ?? cleDEtape(titre);

  // Une clé vide reste une clé aux yeux de l'unicité : deux titres sans lettre ni
  // chiffre se dédoubleraient l'un l'autre, ici comme à l'assemblage. Le refus ne vaut
  // qu'à la création, la clé d'une étape existante n'étant plus en jeu.
  if (cleFigee === null && !cle) {
    return refus("Donnez à cette étape un titre qui porte au moins une lettre ou un chiffre.");
  }

  if (!critere) {
    return refus("Indiquez le critère à vérifier avant de cocher cette étape.");
  }

  const lien = valeurs.lien?.trim() || null;

  // Le message de Zod est en anglais et nomme des schémas d'URI : il ne remonte pas à
  // l'écran, une phrase le remplace, comme pour le critère et pour la saisie.
  if (lien !== null && !lienDEtapeSchema.safeParse(lien).success) {
    return refus("Donnez au lien une adresse complète en http ou https.");
  }

  // La répartition des rôles se refuse ici comme le reste : `enregistrerPlan` lève sur
  // une paire impossible, et une ligne fautive murerait l'ouverture de tout dossier que
  // ce modèle touche, loin de l'écran qui l'a écrite. Un contrôleur nul est toujours
  // valide, d'où le test qui le laisse passer avant d'interroger la paire.
  if (valeurs.controleur !== null && !combinaisonValide(valeurs.acteur, valeurs.controleur)) {
    return refus(
      `Cette répartition n'existe pas. Une étape faite par ${LIBELLE_ACTEUR[valeurs.acteur]} ne peut pas être contrôlée par ${LIBELLE_ACTEUR[valeurs.controleur]}. La personne concernée ne contrôle jamais, et un délégué ne relit que la personne concernée.`,
    );
  }

  if (valeurs.delai !== null && !delaiSchema.safeParse(valeurs.delai).success) {
    return refus(
      `Donnez au délai un nombre entier de jours, entre -${DELAI_MAXIMAL} et ${DELAI_MAXIMAL}.`,
    );
  }

  return {
    ...valeurs,
    titre,
    critere,
    cle,
    marcheASuivre: valeurs.marcheASuivre?.trim() || null,
    lien,
    responsable: valeurs.responsable?.trim() || null,
    remplaceePar: valeurs.remplaceePar?.trim() || null,
    // Dernier passage avant la colonne : une saisie que rien n'aurait relue s'y
    // figerait telle quelle et ferait lever la relecture d'un dossier, des mois plus
    // tard, loin de l'écran qui l'a écrite.
    saisie: valeurs.saisie === null ? null : saisieAttendueSchema.parse(valeurs.saisie),
  };
}

function colonnesDeLEtape(etape: EtapeValidee) {
  return {
    key: etape.cle,
    title: etape.titre,
    doneWhen: etape.critere,
    runbook: etape.marcheASuivre,
    deeplink: etape.lien,
    riskLevel: etape.risque,
    expectedActor: etape.acteur,
    validationBy: etape.controleur,
    delayDays: etape.delai,
    responsible: etape.responsable,
    nature: etape.nature,
    direction: etape.sens,
    replacedBy: etape.remplaceePar,
    input: etape.saisie ?? Prisma.DbNull,
    access:
      etape.acces === null ? Prisma.DbNull : (accesAStocker(etape.acces) as Prisma.InputJsonObject),
  };
}

function traceDeLEtape(etape: EtapeValidee): Record<string, unknown> {
  return {
    cle: etape.cle,
    titre: etape.titre,
    critere: etape.critere,
    marcheASuivre: etape.marcheASuivre,
    lien: etape.lien,
    risque: etape.risque,
    acteur: etape.acteur,
    controleur: etape.controleur,
    delai: etape.delai,
    responsable: etape.responsable,
    nature: etape.nature,
    sens: etape.sens,
    remplaceePar: etape.remplaceePar,
    saisie: etape.saisie,
    acces: etape.acces === null ? null : accesAStocker(etape.acces),
  };
}

/**
 * Le refus opposé à une étape de startup que l'incubateur n'admet pas, ou rien.
 *
 * L'absence de modèle d'incubateur pour ce moment vaut absence d'autorisation, sans
 * quoi un moment que personne n'a encore ouvert serait le plus permissif de tous.
 */
async function completionRefusee(
  proprietaire: string,
  vise: Vise,
): Promise<ResultatDEcriture | null> {
  if (lireProprietaire(proprietaire).type !== "startup") {
    return null;
  }

  const incubateur = await modeleExistant(CLE_INCUBATEUR, vise);
  return incubateur?.startupsMayExtend === true ? null : refus(refusDeCompletion(vise));
}

const ENUMERATION = new Intl.ListFormat("fr", { type: "conjunction" });

/** Ce que le plan ne reprend pas quand l'étape vient d'un connecteur. */
const REGLAGES_SANS_EFFET_SUR_UN_ACCES: readonly [string, (etape: EtapeValidee) => boolean][] = [
  ["la marche à suivre", ({ marcheASuivre }) => marcheASuivre !== null],
  ["le lien", ({ lien }) => lien !== null],
  ["la valeur à saisir", ({ saisie }) => saisie !== null],
  ["le délai", ({ delai }) => delai !== null],
  ["le responsable", ({ responsable }) => responsable !== null],
  ["la nature", ({ nature }) => nature !== "ACTION"],
];

/**
 * Le refus opposé à l'accès d'une étape, ou rien. Le scope se vérifie ici pour que l'erreur
 * se lise sur l'écran qui l'a écrite, et de nouveau à chaque calcul de plan.
 */
function accesRefuse(
  proprietaire: string,
  vise: Vise,
  etape: EtapeValidee,
): ResultatDEcriture | null {
  const { acces, sens, titre, cle, acteur, controleur } = etape;

  if (acces === null) {
    return null;
  }

  if (!estLibre(vise) || proprietaire !== CLE_INCUBATEUR) {
    return refus(
      "Seule une étape de l'incubateur, dans un modèle libre, porte un accès. Retirez l'accès de cette étape.",
    );
  }

  if (acces.sens !== sens) {
    return refus("Le sens de l'étape et celui de son accès diffèrent. Rechargez la page.");
  }

  // Le plan reprend l'accès au connecteur, dont l'étape ne porte ni acteur ni contrôleur.
  if (acteur !== "OPERATOR" || controleur !== null) {
    return refus(
      "Une étape qui porte un accès revient à un opérateur, sans contrôleur. Changez l'acteur et retirez le contrôleur, ou retirez l'accès.",
    );
  }

  const perdus = REGLAGES_SANS_EFFET_SUR_UN_ACCES.filter(([, porte]) => porte(etape)).map(
    ([nom]) => nom,
  );
  if (perdus.length > 0) {
    return refus(
      `Le plan ne reprend pas ces réglages d'une étape qui porte un accès : ${ENUMERATION.format(perdus)}. Laissez-les à leur valeur par défaut, ou retirez l'accès.`,
    );
  }

  if (acces.systeme === null) {
    return null;
  }

  const catalogue = catalogueDOctroi();
  const systeme = catalogue.find(({ key }) => key === acces.systeme);

  if (!systeme) {
    return refus("Ce système n'est pas dans la liste. Rechargez la page.");
  }

  if (acces.sens === "EXIT") {
    return null;
  }

  if (!systeme.octroiDeclare) {
    return refus("Ce système n'ouvre aucun accès depuis l'outil. Choisissez-en un autre.");
  }

  const { profils } = profilsDesEtapes([{ cle, titre, acces }], AUCUN_CHOIX);
  const motifs = verifierProfils(profils, catalogue).map(({ motif }) => motif);

  return motifs.length === 0
    ? null
    : refus(`L'accès de cette étape ne peut pas être ouvert. ${motifs.join(" ")}`);
}

/**
 * Ajoute une étape à un modèle, à la suite des siennes.
 *
 * Le refus d'une étape de startup se joue ici et à l'assemblage, délibérément : ici
 * une phrase dit quoi faire, là-bas l'étape déjà écrite est écartée avec sa raison.
 */
export async function ajouterEtape(
  proprietaire: string,
  modele: ModeleVise,
  valeurs: EtapeSaisie,
): Promise<ResultatDEcriture> {
  const etape = valider(valeurs, null);
  if ("ok" in etape) {
    return etape;
  }

  const vise = await lireVise(modele);
  if (!vise) {
    return refus(MODELE_DISPARU);
  }

  const refuse =
    (await completionRefusee(proprietaire, vise)) ?? accesRefuse(proprietaire, vise, etape);
  if (refuse) {
    return refuse;
  }

  const templateId = await creerModele(proprietaire, vise);
  const derniere = await prisma.planTemplateStep.findFirst({
    where: { templateId },
    orderBy: { position: "desc" },
    select: { position: true },
  });

  try {
    await actionTracee({
      action: "modele.etape.ajout",
      targetType: "modele",
      targetId: cible(proprietaire, vise),
      after: { ...momentTrace(vise), ...traceDeLEtape(etape) },
      revalider: cheminsDuModele(proprietaire, vise),
      ecrire: async () => {
        await prisma.planTemplateStep.create({
          data: {
            templateId,
            position: (derniere?.position ?? -1) + 1,
            ...colonnesDeLEtape(etape),
          },
        });
      },
    });
  } catch (erreur) {
    if (!estCollision(erreur)) {
      throw erreur;
    }
    return refus(
      `Ce modèle porte déjà une étape sous la clé « ${etape.cle} ». Changez les mots du titre de l'étape que vous ajoutez.`,
    );
  }

  return FAIT;
}

async function etapeEnBase(etapeId: string) {
  const etape = await prisma.planTemplateStep.findUnique({
    where: { id: etapeId },
    select: {
      id: true,
      ...SELECTION_ETAPE,
      template: {
        select: {
          id: true,
          ownerKey: true,
          kind: true,
          extendsId: true,
          _count: { select: { steps: true } },
        },
      },
    },
  });
  if (!etape) {
    return null;
  }

  const { id, kind, extendsId } = etape.template;
  const vise = await lireVise(kind === "CUSTOM" ? { libre: extendsId ?? id } : kind);
  return vise && { ...etape, vise, proprietaire: etape.template.ownerKey };
}

function avantDeLEtape(etape: LigneDEtape): Record<string, unknown> {
  return {
    cle: etape.key,
    position: etape.position,
    titre: etape.title,
    critere: etape.doneWhen,
    marcheASuivre: etape.runbook,
    lien: etape.deeplink,
    risque: etape.riskLevel,
    acteur: etape.expectedActor,
    controleur: etape.validationBy,
    delai: etape.delayDays,
    responsable: etape.responsible,
    nature: etape.nature,
    sens: etape.direction,
    remplaceePar: etape.replacedBy,
    saisie: etape.input,
    acces: etape.access,
  };
}

/**
 * Réécrit une étape d'un modèle. Sa clé, elle, ne bouge pas : figée à la création,
 * c'est elle qui fait de cette étape la même étape d'un plan à l'autre, et deux
 * modèles qui déclarent le même geste continuent de n'en faire faire qu'un.
 *
 * Ne touche aucun plan déjà instancié, les étapes étant figées à leur création. Un
 * titre ou un critère réécrit déplace en revanche l'empreinte du plan : un brouillon
 * en cours se découvre obsolète au prochain calcul et se répare par un recalcul, ce
 * qui est le seul chemin par lequel une correction atteint un dossier ouvert.
 *
 * Le même refus qu'à l'ajout, et pour la même raison : une autorisation refermée vaut
 * pour la réécriture d'une étape de startup comme pour son écriture, sans quoi ce que
 * l'ajout interdit se rattrape en renommant une étape déjà posée.
 */
export async function modifierEtape(
  etapeId: string,
  valeurs: EtapeSaisie,
): Promise<ResultatDEcriture> {
  const etape = await etapeEnBase(etapeId);
  if (!etape) {
    return refus("Cette étape n'existe plus.");
  }

  const nouvelle = valider(valeurs, etape.key);
  if ("ok" in nouvelle) {
    return nouvelle;
  }

  const refuse =
    (await completionRefusee(etape.proprietaire, etape.vise)) ??
    accesRefuse(etape.proprietaire, etape.vise, nouvelle);
  if (refuse) {
    return refuse;
  }

  await actionTracee({
    action: "modele.etape.modification",
    targetType: "modele",
    targetId: cible(etape.proprietaire, etape.vise),
    before: avantDeLEtape(etape),
    after: { ...momentTrace(etape.vise), ...traceDeLEtape(nouvelle) },
    revalider: cheminsDuModele(etape.proprietaire, etape.vise),
    ecrire: async () => {
      await prisma.planTemplateStep.update({
        where: { id: etape.id },
        data: colonnesDeLEtape(nouvelle),
      });
    },
  });

  return FAIT;
}

class ModeleQuiSeViderait extends Error {}

function refusDeVider(moment: MomentSysteme): ResultatDEcriture {
  return refus(
    `Le modèle ${DU_MOMENT[moment]} doit garder au moins une étape. Ajoutez la suivante avant de retirer celle-ci.`,
  );
}

/**
 * Le compte se refait sous verrou : deux retraits simultanés liraient sinon chacun deux
 * étapes, et videraient ensemble un modèle qui doit en garder une.
 */
async function retirerSousVerrou(
  etapeId: string,
  modeleId: string,
  doitEnGarderUne: boolean,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (doitEnGarderUne) {
      await tx.$queryRaw`SELECT id FROM "PlanTemplate" WHERE id = ${modeleId} FOR UPDATE`;
      const autres = await tx.planTemplateStep.count({
        where: { templateId: modeleId, id: { not: etapeId } },
      });
      if (autres === 0) {
        throw new ModeleQuiSeViderait();
      }
    }
    await tx.planTemplateStep.deleteMany({ where: { id: etapeId } });
  });
}

/**
 * Retire une étape d'un modèle, franchement.
 *
 * Pas de colonne « retirée le » : elle obligerait tous les lecteurs à la filtrer pour
 * un objet qui n'a pas d'historique propre. La trace porte l'étape entière dans son
 * `before`, et le journal est cet historique.
 */
export async function retirerEtape(etapeId: string): Promise<ResultatDEcriture> {
  const etape = await etapeEnBase(etapeId);
  if (!etape) {
    return refus("Cette étape n'existe plus.");
  }

  const systeme =
    !estLibre(etape.vise) && etape.proprietaire === CLE_INCUBATEUR ? etape.vise : null;
  if (systeme && etape.template._count.steps === 1) {
    return refusDeVider(systeme);
  }

  const retrait = actionTracee({
    action: "modele.etape.retrait",
    targetType: "modele",
    targetId: cible(etape.proprietaire, etape.vise),
    before: avantDeLEtape(etape),
    after: { ...momentTrace(etape.vise), cle: etape.key },
    revalider: cheminsDuModele(etape.proprietaire, etape.vise),
    ecrire: () => retirerSousVerrou(etape.id, etape.template.id, systeme !== null),
  });

  try {
    await retrait;
  } catch (erreur) {
    if (systeme && erreur instanceof ModeleQuiSeViderait) {
      return refusDeVider(systeme);
    }
    throw erreur;
  }

  return FAIT;
}
