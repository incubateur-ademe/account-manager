import {
  type Acteur,
  dossierVivant,
  type EtatDossier,
  type EtatPlan,
  type GenreDossier,
  type SensDossier,
} from "@/core/dossier";
import type { StepDirection, StepNature } from "@/generated/prisma/enums";

/**
 * Ce qu'un dossier dit de lui-même selon son genre.
 *
 * Un seul mécanisme porte l'arrivée et le départ, mais les mots ne se réutilisent
 * pas : « déjà absent » proposé sous une étape d'octroi, ou « aucun accès n'a été
 * coupé » sur une arrivée annulée, feraient dire à l'écran le contraire de ce que le
 * dossier prépare. Les phrases vivent ici plutôt qu'en ternaires dispersés, parce que
 * cinq fichiers les partagent et qu'une seule oubliée suffit à mentir.
 */
export interface LibelleDossier {
  /** Le nom du sens, en tête de l'écran de dossier et dans les listes. */
  nom: string;
  /** Le geste qui ouvre le dossier depuis une fiche, et le titre de sa modale. */
  ouvrir: string;
  aideOuverture: string;
  /** Ce qui introduit la date d'effet dans l'en-tête du dossier. */
  dateDEffet: string;
  ouvertureExplication: string;
  /** Quand on retombe sur un dossier déjà ouvert plutôt que d'en créer un second. */
  dejaOuvert: string;
  /** Le lien qui remplace `ouvrir` quand un dossier de ce sens est déjà ouvert. */
  enCours: string;
  /** L'encart qui rappelle qu'un pointage ne déclenche rien. */
  cocher: string;
  /**
   * Ce sur quoi un droit de participer peut se poser, dans la phrase qui le refuse.
   * Décliné parce que le genre du mot emporte l'accord de toute la clause.
   */
  droitPossibleSur: string;
  /** Titre de la liste des étapes, selon ce que le plan est devenu. */
  aFaire: string;
  restant: string;
  propose: string;
  /** Pourquoi un plan sans étape n'en porte aucune. */
  planVide: string;
  /** La suite de la phrase quand aucun plan n'a pu être enregistré. */
  sansPlanIssue: string;
  /** La dérive d'un brouillon que le calcul du jour dément. */
  derive: string;
  /** Pourquoi un plan confirmé ne porte pas toutes les étapes déclarées aujourd'hui. */
  ecart: string;
  /** Ce qu'une étape en échec a laissé derrière elle. */
  echecTitre: string;
  annule: string;
  annuler: string;
  annulationTitre: string;
  annulationConsequence: string;
  annulationEffet: string;
  annulationSuite: string;
  motif: string;
  motifExemple: string;
  motifAttendu: string;
}

/** Le nom d'un dossier. Un modèle libre porte le sien, figé à l'ouverture du dossier. */
export function nomDuDossier(genre: GenreDossier, nomDuModele: string | null): string {
  return genre === "CUSTOM" && nomDuModele !== null ? nomDuModele : LIBELLE_DOSSIER[genre].nom;
}

export const REFUS_DATE_D_ARRIVEE =
  "Cette date d'arrivée n'existe pas. Corrigez-la, ou laissez le champ vide.";

export const REFUS_CONSTAT_SUR_UN_NEUTRE =
  "Cette étape n'ouvre ni ne retire d'accès. Déclarez-la faite ou en échec.";

/**
 * Le pointage qui constate que quelqu'un est passé avant. Il suit le sens de l'étape et
 * non celui du dossier : proposer « déjà absent » sous un octroi reviendrait à faire
 * signer l'inverse de ce qui a été fait. Son refus nomme le seul choix qui vaut.
 */
export const CONSTAT_DU_SENS: Record<
  SensDossier,
  { valeur: string; libelle: string; refus: string }
> = {
  ONBOARDING: {
    valeur: "deja-present",
    libelle: "Déjà présent",
    refus: "Cette étape ouvre un accès. Seul « Déjà présent » s'y déclare.",
  },
  OFFBOARDING: {
    valeur: "deja-absent",
    libelle: "Déjà absent",
    refus: "Cette étape retire un accès. Seul « Déjà absent » s'y déclare.",
  },
};

export const LIBELLE_DOSSIER: Record<GenreDossier, LibelleDossier> = {
  ONBOARDING: {
    nom: "Arrivée",
    ouvrir: "Préparer l'arrivée",
    aideOuverture:
      "Ouvrir un dossier d'arrivée et calculer les accès à donner, système par système. Rien n'est exécuté.",
    dateDEffet: "arrivée le",
    ouvertureExplication: "Rien n'est exécuté tant que vous n'avez pas confirmé le plan.",
    dejaOuvert:
      "Un dossier d'arrivée était déjà ouvert pour cette personne. Le voici, aucun autre n'a été créé.",
    enCours: "Ouvrir le dossier d'arrivée en cours",
    cocher:
      "Cocher une étape n'exécute rien, votre déclaration est seulement enregistrée. La prochaine lecture du système dira si le compte est apparu.",
    droitPossibleSur: "une arrivée décidée et pas encore close",
    aFaire: "Étapes à faire",
    restant: "Étapes restantes",
    propose: "Étapes proposées par ce plan",
    planVide:
      "Aucune étape. Le profil manque ou n'ouvre rien sur les systèmes couverts, et aucun modèle d'arrivée ne concerne cette personne. Complétez l'un ou l'autre pour remplir la liste.",
    sansPlanIssue: " Annulez-la, puis ouvrez une nouvelle arrivée.",
    derive:
      "Les accès disponibles sur les systèmes ont changé depuis son calcul. Il ne peut plus être confirmé en l'état.",
    ecart: "Le rattachement de cette personne a changé depuis ce plan :",
    echecTitre: "Des accès n'ont pas été donnés",
    annule: "arrivée annulée",
    annuler: "Annuler cette arrivée",
    annulationTitre: "Cette arrivée a été annulée",
    annulationConsequence:
      "Ce dossier n'a ouvert aucun accès. Vous pouvez ouvrir une nouvelle arrivée.",
    annulationEffet: "Annuler n'ouvre et ne retire aucun accès.",
    annulationSuite:
      "La fiche de la personne n'annoncera plus cette arrivée. Vous pourrez en ouvrir une nouvelle.",
    motif: "Raison de l'annulation de cette arrivée",
    motifExemple: "Recrutement abandonné",
    motifAttendu: "Indiquez la raison de l'annulation de cette arrivée.",
  },
  OFFBOARDING: {
    nom: "Départ",
    ouvrir: "Préparer le départ",
    aideOuverture:
      "Ouvrir un dossier de départ et calculer les accès à retirer, système par système. Rien n'est exécuté.",
    dateDEffet: "fin de mission au",
    ouvertureExplication:
      "Un dossier s'ouvre avec la liste des accès à retirer. Rien n'est exécuté. Il vous restera à confirmer le plan, puis à cocher les étapes.",
    dejaOuvert:
      "Un dossier de départ était déjà ouvert pour cette personne. Le voici, aucun autre n'a été créé.",
    enCours: "Ouvrir le dossier de départ en cours",
    cocher:
      "Cocher une étape n'exécute rien, votre déclaration est seulement enregistrée. La prochaine lecture du système dira si le compte a disparu.",
    droitPossibleSur: "un départ décidé et pas encore clos",
    aFaire: "Étapes à faire",
    restant: "Étapes restantes",
    propose: "Étapes proposées par ce plan",
    planVide:
      "Aucune étape. Aucun compte rattaché de façon sûre n'a été trouvé sur les systèmes couverts.",
    sansPlanIssue: " Annulez-le, puis ouvrez un nouveau départ.",
    // Sans nommer de cause, depuis qu'une tolérance peut écarter un système du calcul :
    // l'écart vient alors d'une décision humaine datée, et accuser les accès observés
    // enverrait chercher du côté de la collecte une différence que personne n'y trouvera.
    derive:
      "Le calcul du jour donne une autre liste. Ce plan ne peut plus être confirmé en l'état.",
    ecart: "Le rattachement de cette personne a changé depuis ce plan :",
    echecTitre: "Des accès sont restés ouverts",
    annule: "départ annulé",
    annuler: "Annuler ce départ",
    annulationTitre: "Ce départ a été annulé",
    annulationConsequence:
      "Ce dossier n'a coupé aucun accès. Vous pouvez ouvrir un nouveau départ.",
    annulationEffet: "Annuler ne coupe et ne rouvre aucun accès.",
    annulationSuite:
      "La fiche de la personne n'annoncera plus ce départ. Vous pourrez en ouvrir un nouveau.",
    motif: "Raison de l'annulation de ce départ",
    motifExemple: "Mission prolongée jusqu'en…",
    motifAttendu: "Indiquez la raison de l'annulation de ce départ.",
  },
  CUSTOM: {
    nom: "Modèle appliqué",
    ouvrir: "Appliquer un modèle",
    aideOuverture: "Ouvrir un dossier avec les étapes d'un modèle libre. Rien n'est exécuté.",
    dateDEffet: "prévu le",
    ouvertureExplication: "Rien n'est exécuté tant que vous n'avez pas confirmé le plan.",
    dejaOuvert:
      "Ce modèle était déjà en cours pour cette personne. Voici son dossier, aucun autre n'a été créé.",
    enCours: "Ouvrir le dossier en cours",
    cocher: "Cocher une étape n'exécute rien, votre déclaration est seulement enregistrée.",
    droitPossibleSur: "un dossier décidé et pas encore clos",
    aFaire: "Étapes à faire",
    restant: "Étapes restantes",
    propose: "Étapes proposées par ce plan",
    planVide:
      "Aucune étape. Le modèle ne prévoit rien pour cette personne. Complétez-le pour remplir la liste.",
    sansPlanIssue: " Annulez-le, puis appliquez de nouveau le modèle.",
    derive:
      "Le calcul du jour donne une autre liste. Ce plan ne peut plus être confirmé en l'état.",
    ecart: "Le modèle appliqué donne une autre liste depuis ce plan :",
    echecTitre: "Des étapes ont échoué",
    annule: "dossier annulé",
    annuler: "Annuler ce dossier",
    annulationTitre: "Ce dossier a été annulé",
    annulationConsequence:
      "Ce dossier n'a ouvert ni retiré aucun accès. Vous pouvez appliquer de nouveau le modèle.",
    annulationEffet: "Annuler n'ouvre et ne retire aucun accès.",
    annulationSuite:
      "La fiche de la personne n'annoncera plus ce dossier. Vous pourrez appliquer de nouveau le modèle.",
    motif: "Raison de l'annulation de ce dossier",
    motifExemple: "Changement d'équipe reporté",
    motifAttendu: "Indiquez la raison de l'annulation de ce dossier.",
  },
};

/**
 * L'état d'un dossier, dit en français. Table exhaustive : ajouter une valeur à
 * l'énum fera tomber le typecheck plutôt que d'afficher la constante brute.
 */
export const LIBELLE_ETAT_DOSSIER: Record<EtatDossier, string> = {
  WATCH: "en veille",
  CANDIDATE: "à instruire",
  CONFIRMED: "confirmé",
  CANCELLED: "annulé",
  DONE: "clos",
};

export const PLAN_A_CONFIRMER = "plan à confirmer";

/**
 * Ce que l'état seul tait : une arrivée naît confirmée, si bien que son badge l'affirmait
 * avant que quiconque ait répondu de sa liste. Un brouillon vide ne se confirme pas, il
 * ne s'annonce donc pas.
 */
export function attendSaConfirmation(
  etat: EtatDossier,
  plan: { etat: EtatPlan; etapes: number } | null,
): boolean {
  return dossierVivant(etat) && plan !== null && plan.etat === "DRAFT" && plan.etapes > 0;
}

/**
 * Qui agit sur une étape, dit en français et au nominatif. Le vocabulaire vit ici et
 * non dans l'écran des modèles : l'écriture d'un modèle refuse une répartition
 * impossible par une phrase, et cette phrase se compose côté serveur là où l'écran qui
 * offre les mêmes mots est un composant client.
 */
export const LIBELLE_ACTEUR: Record<Acteur, string> = {
  OPERATOR: "un opérateur",
  SUBJECT: "la personne concernée",
  DELEGATE: "un délégué",
};

export const LIBELLE_NATURE: Record<StepNature, string> = {
  ACTION: "geste",
  NOTIFICATION: "notification",
  VERIFICATION: "vérification",
};

export const LIBELLE_SENS: Record<StepDirection, string> = {
  ENTRY: "entrée",
  EXIT: "sortie",
  NEUTRAL: "neutre",
};

export const REFUS_MODELE_SUPPRIME =
  "Le modèle de ce dossier a été supprimé, son plan ne se calcule plus. Annulez le dossier, puis appliquez un autre modèle.";

/** Un plan confirmé ne s'annule plus : la sortie est de solder ses étapes. */
export const REFUS_MODELE_SUPPRIME_PLAN_CONFIRME =
  "Le modèle de ce dossier a été supprimé, son plan ne se calcule plus. Pointez les étapes restantes, puis clôturez le dossier.";
