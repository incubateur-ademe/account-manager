import type { Acteur } from "@/core/dossier";
import {
  CLE_INCUBATEUR,
  PREFIXE_PROFIL,
  type SaisieAttendue,
  saisieAttendueSchema,
} from "@/core/modele-plan";
import type { RiskLevel, StepDirection, StepNature, TemplateKind } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { type LigneDEtape, SELECTION_ETAPE } from "@/lib/modele-plan";
import { policy } from "@/lib/policy";

/**
 * La lecture des modèles telle que les écrans d'édition la veulent, et elle diffère
 * de celle du calcul d'un plan sur un point : une saisie illisible fait écarter
 * l'étape du plan, alors qu'ici elle s'affiche pour être réparée. Un écran de
 * réparation qui masquerait ce qu'il sert à corriger ne servirait à rien.
 */

/** Les deux moments, dans l'ordre où ils se lisent. */
export const MOMENTS = [
  { moment: "ONBOARDING", titre: "Arrivée", quoi: "Étapes d'une arrivée." },
  { moment: "OFFBOARDING", titre: "Départ", quoi: "Étapes d'un départ." },
] as const satisfies readonly { moment: TemplateKind; titre: string; quoi: string }[];

export interface ProfilDeclare {
  cle: string;
  libelle: string;
  base: boolean;
}

/**
 * Les profils de la politique, ou `null` quand elle n'a pas pu être lue. Une liste vide
 * à la place ferait passer tous les modèles de profil pour détachés.
 */
export function profilsDeclares(): readonly ProfilDeclare[] | null {
  try {
    return policy().profiles.map((profil) => ({
      cle: profil.key,
      libelle: profil.label,
      base: profil.base === true,
    }));
  } catch (erreur) {
    console.error("[modèles] politique illisible, aucun profil n'est listé", erreur);
    return null;
  }
}

export interface EtapeAffichee {
  id: string;
  titre: string;
  critere: string;
  marcheASuivre: string | null;
  lien: string | null;
  risque: RiskLevel;
  acteur: Acteur;
  controleur: Acteur | null;
  saisie: SaisieAttendue | null;
  delai: number | null;
  responsable: string | null;
  nature: StepNature;
  sens: StepDirection;
  remplaceePar: string | null;
  /**
   * Vrai quand la valeur stockée n'est pas une saisie attendue. L'étape s'affiche
   * quand même : c'est depuis cet écran qu'elle se répare, et la faire disparaître
   * laisserait un dossier inouvrable sans rien pour le corriger.
   */
  saisieIllisible: boolean;
}

export interface ModeleAffiche {
  moment: TemplateKind;
  /** Faux tant que personne n'a rien déclaré pour ce moment. */
  existe: boolean;
  startupsPeuventCompleter: boolean;
  etapes: readonly EtapeAffichee[];
}

function etapeAffichee(etape: LigneDEtape & { id: string }): EtapeAffichee {
  const saisie = etape.input == null ? null : saisieAttendueSchema.safeParse(etape.input);

  return {
    id: etape.id,
    titre: etape.title,
    critere: etape.doneWhen,
    marcheASuivre: etape.runbook,
    lien: etape.deeplink,
    risque: etape.riskLevel,
    acteur: etape.expectedActor,
    controleur: etape.validationBy,
    saisie: saisie?.success === true ? saisie.data : null,
    delai: etape.delayDays,
    responsable: etape.responsible,
    nature: etape.nature,
    sens: etape.direction,
    remplaceePar: etape.replacedBy,
    saisieIllisible: saisie !== null && !saisie.success,
  };
}

/**
 * Les deux modèles d'un propriétaire, celui qui n'existe pas encore compris : un
 * moment sans modèle n'est pas une page absente, c'est une page vide où se déclare la
 * première étape.
 */
export async function modelesDuProprietaire(proprietaire: string): Promise<ModeleAffiche[]> {
  const lignes = await prisma.planTemplate.findMany({
    where: { ownerKey: proprietaire },
    select: {
      kind: true,
      startupsMayExtend: true,
      steps: {
        orderBy: [{ position: "asc" }, { key: "asc" }],
        select: { id: true, ...SELECTION_ETAPE },
      },
    },
  });

  return MOMENTS.map(({ moment }) => {
    const ligne = lignes.find((candidate) => candidate.kind === moment);

    return ligne
      ? {
          moment,
          existe: true,
          startupsPeuventCompleter: ligne.startupsMayExtend,
          etapes: ligne.steps.map(etapeAffichee),
        }
      : { moment, existe: false, startupsPeuventCompleter: false, etapes: [] };
  });
}

/** Les responsables déjà nommés dans un modèle, proposés à la saisie. */
export async function responsablesEmployes(): Promise<string[]> {
  const lignes = await prisma.planTemplateStep.findMany({
    where: { responsible: { not: null } },
    distinct: ["responsible"],
    orderBy: { responsible: "asc" },
    select: { responsible: true },
  });

  return lignes.flatMap(({ responsible }) => (responsible === null ? [] : [responsible]));
}

export interface EtapeAAutomatiser {
  id: string;
  proprietaire: string;
  moment: TemplateKind;
  titre: string;
  remplaceePar: string;
}

/** Les étapes que quelque chose doit remplacer un jour, tous modèles confondus. */
export async function etapesAAutomatiser(): Promise<EtapeAAutomatiser[]> {
  const lignes = await prisma.planTemplateStep.findMany({
    where: { replacedBy: { not: null } },
    orderBy: [{ replacedBy: "asc" }, { title: "asc" }],
    select: {
      id: true,
      title: true,
      replacedBy: true,
      template: { select: { ownerKey: true, kind: true } },
    },
  });

  return lignes.flatMap(({ id, title, replacedBy, template }) =>
    replacedBy === null
      ? []
      : [
          {
            id,
            proprietaire: template.ownerKey,
            moment: template.kind,
            titre: title,
            remplaceePar: replacedBy,
          },
        ],
  );
}

/**
 * Le droit des startups de compléter chaque moment, tel que le modèle de
 * l'incubateur le porte. L'absence de modèle vaut absence d'autorisation, faute de
 * quoi un moment que personne n'a encore ouvert serait le plus permissif de tous.
 */
export async function autorisationsDeLIncubateur(): Promise<Record<TemplateKind, boolean>> {
  const lignes = await prisma.planTemplate.findMany({
    where: { ownerKey: CLE_INCUBATEUR },
    select: { kind: true, startupsMayExtend: true },
  });

  const ouvert = (moment: TemplateKind) =>
    lignes.find((ligne) => ligne.kind === moment)?.startupsMayExtend ?? false;

  return { ONBOARDING: ouvert("ONBOARDING"), OFFBOARDING: ouvert("OFFBOARDING") };
}

/**
 * Vrai quand aucune étape de sortie du départ de l'incubateur n'attend de second regard.
 *
 * La garantie « personne n'instruit son propre départ de bout en bout » est tenue par
 * une donnée et non par du code, si bien qu'elle se défait sans bruit. Retirer le
 * dernier contrôleur est une modification de modèle comme une autre, et ce compte est
 * le seul endroit d'où l'écart se voit.
 */
export async function departSansSecondRegard(): Promise<boolean> {
  const relues = await prisma.planTemplateStep.count({
    where: {
      template: { ownerKey: CLE_INCUBATEUR, kind: "OFFBOARDING" },
      direction: "EXIT",
      validationBy: { not: null },
    },
  });

  return relues === 0;
}

/**
 * Le nombre d'étapes de startup qu'un moment fermé neutralise.
 *
 * Ce compte n'est pas décoratif : refermer l'autorisation ne supprime rien, si bien
 * que sans lui des étapes déclarées cesseraient d'être demandées sans que personne ne
 * l'apprenne.
 */
export async function etapesNeutralisees(
  autorise: Record<TemplateKind, boolean>,
  proprietaire?: string,
): Promise<Record<TemplateKind, number>> {
  const compter = async (moment: TemplateKind) =>
    autorise[moment]
      ? 0
      : prisma.planTemplateStep.count({
          where: {
            template: {
              kind: moment,
              ...(proprietaire === undefined
                ? // Un profil appartient à l'incubateur : rien ne ferme ses étapes.
                  {
                    NOT: [
                      { ownerKey: CLE_INCUBATEUR },
                      { ownerKey: { startsWith: PREFIXE_PROFIL } },
                    ],
                  }
                : { ownerKey: proprietaire }),
            },
          },
        });

  const [arrivee, depart] = await Promise.all([compter("ONBOARDING"), compter("OFFBOARDING")]);
  return { ONBOARDING: arrivee, OFFBOARDING: depart };
}
