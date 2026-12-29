"use server";

import { redirect } from "next/navigation";

import type { AccesDEtape } from "@/core/acces-modele";
import type { Acteur } from "@/core/dossier";
import { cheminDuModeleLibre, type SaisieAttendue, saisieAttendueSchema } from "@/core/modele-plan";
import { lireScopeSaisi } from "@/core/scope-saisi";
import { type RiskLevel, StepDirection, StepNature } from "@/generated/prisma/enums";
import {
  ajouterEtape,
  basculerAutorisation,
  creerModeleLibre,
  type EtapeSaisie,
  type ModeleVise,
  modifierEtape,
  type ResultatDEcriture,
  retirerEtape,
  supprimerModeleLibre,
} from "@/lib/modele-plan-edition";
import { requireOperateur } from "@/lib/session";

/**
 * Les gestes d'édition d'un modèle. Chacun pose `requireOperateur()` avant sa
 * première lecture en base : les fonctions de `modele-plan-edition` ne la posent pas
 * et s'appuient sur leur appelant, faute de quoi une session hors de l'allowlist
 * apprendrait ce qui existe avant d'être refusée.
 *
 * Aucune règle métier ici : le trim, la clé dérivée du titre, le refus d'un critère
 * vide, celui d'une autorisation fermée et la collision de clé vivent dans la
 * bibliothèque, qui les tient pour toutes les portes d'entrée à venir.
 */

export interface EtatModele {
  erreur?: string;
}

/**
 * Un refus de lecture, distinct d'`EtatModele` dont le champ est facultatif : sur une
 * union, une propriété optionnelle ne discrimine rien, et l'appel partait avec un
 * refus pour valeurs.
 */
type Refus = { erreur: string };

const FAIT: EtatModele = {};

function rendu(resultat: ResultatDEcriture): EtatModele {
  return resultat.ok ? FAIT : { erreur: resultat.erreur };
}

function texte(formData: FormData, champ: string): string {
  return String(formData.get(champ) ?? "").trim();
}

function lireModele(formData: FormData): ModeleVise | null {
  const libre = texte(formData, "modeleLibre");
  if (libre) {
    return { libre };
  }

  const valeur = texte(formData, "moment");
  return valeur === "ONBOARDING" || valeur === "OFFBOARDING" ? valeur : null;
}

function lireRisque(formData: FormData): RiskLevel {
  const valeur = texte(formData, "risque");
  return valeur === "HIGH" || valeur === "MEDIUM" ? valeur : "LOW";
}

const ACTEURS: readonly Acteur[] = ["OPERATOR", "SUBJECT", "DELEGATE"];

function estActeur(valeur: string): valeur is Acteur {
  return (ACTEURS as readonly string[]).includes(valeur);
}

/**
 * Les deux rôles d'une étape, et ils refusent une valeur inconnue au lieu de retomber
 * sur un défaut comme `lireRisque`. Retomber en silence sur « aucun contrôleur »
 * retirerait un contrôle qu'un opérateur croit avoir posé, ce qui est le sens
 * dangereux ; retomber sur « à l'opérateur » relèverait de la même faute.
 */
function lireActeur(formData: FormData): Acteur | Refus {
  const valeur = texte(formData, "acteur");
  return estActeur(valeur)
    ? valeur
    : { erreur: "Acteur inconnu. Dites qui doit faire cette étape." };
}

function lireControleur(formData: FormData): Acteur | null | Refus {
  const valeur = texte(formData, "controleur");
  if (!valeur) {
    return null;
  }
  return estActeur(valeur)
    ? valeur
    : { erreur: "Contrôleur inconnu. Dites qui doit relire cette étape, ou personne." };
}

function lireNature(formData: FormData): StepNature | Refus {
  const valeur = texte(formData, "nature");
  return (
    Object.values(StepNature).find((nature) => nature === valeur) ?? {
      erreur: "Cette nature n'est pas dans la liste. Rechargez la page.",
    }
  );
}

function lireSens(formData: FormData): StepDirection | Refus {
  const valeur = texte(formData, "sens");
  return (
    Object.values(StepDirection).find((sens) => sens === valeur) ?? {
      erreur: "Ce sens n'est pas dans la liste. Rechargez la page.",
    }
  );
}

/** Un champ vide vaut aucun délai. Les bornes se vérifient dans la bibliothèque. */
function lireDelai(formData: FormData): number | null | Refus {
  const valeur = texte(formData, "delai");
  if (!valeur) {
    return null;
  }
  return /^-?\d+$/.test(valeur)
    ? Number(valeur)
    : { erreur: "Donnez au délai un nombre entier de jours, ou laissez-le vide." };
}

/**
 * La saisie attendue, telle que le formulaire l'exprime : un libellé vide dit que
 * l'étape ne demande qu'une case cochée. Validée avant d'atteindre la colonne, sans
 * quoi elle se figerait telle quelle dans un plan et ferait lever la relecture d'un
 * dossier des mois plus tard, loin de l'écran qui l'a écrite.
 */
function lireSaisie(formData: FormData): SaisieAttendue | null | Refus {
  const libelle = texte(formData, "saisieLibelle");
  if (!libelle) {
    return null;
  }

  const saisie = saisieAttendueSchema.safeParse({
    libelle,
    obligatoire: formData.get("saisieObligatoire") === "oui",
  });

  return saisie.success
    ? saisie.data
    : { erreur: "La valeur demandée au moment de cocher a besoin d'un libellé lisible." };
}

/** La valeur du choix « Tous les systèmes », qu'aucune clé de connecteur ne porte. */
const TOUS_LES_SYSTEMES = "*";

/** Un système laissé vide dit que l'étape se fait à la main. */
function lireAcces(formData: FormData, sens: StepDirection): AccesDEtape | null | Refus {
  const systeme = texte(formData, "accesSysteme");
  if (!systeme || sens === "NEUTRAL") {
    return null;
  }

  if (sens === "EXIT") {
    return { sens, systeme: systeme === TOUS_LES_SYSTEMES ? null : systeme };
  }

  const duree = texte(formData, "accesEcheance");
  if (duree && !/^[1-9]\d{0,3}$/.test(duree)) {
    return { erreur: "Donnez à l'échéance un nombre entier de jours, ou laissez-la vide." };
  }

  const scope =
    formData.get("accesAChoisir") === "oui" ? null : lireScopeSaisi(texte(formData, "accesScope"));
  if (scope === null && formData.get("accesAChoisir") !== "oui") {
    return { erreur: "Écrivez le scope de l'accès à raison d'une clé et de sa valeur par ligne." };
  }

  return { sens, systeme, scope, ...(duree ? { expiresInDays: Number(duree) } : {}) };
}

function lireEtape(formData: FormData): EtapeSaisie | Refus {
  const saisie = lireSaisie(formData);
  if (saisie !== null && "erreur" in saisie) {
    return saisie;
  }

  const acteur = lireActeur(formData);
  if (typeof acteur !== "string") {
    return acteur;
  }

  const controleur = lireControleur(formData);
  if (controleur !== null && typeof controleur !== "string") {
    return controleur;
  }

  const nature = lireNature(formData);
  if (typeof nature !== "string") {
    return nature;
  }

  const sens = lireSens(formData);
  if (typeof sens !== "string") {
    return sens;
  }

  const acces = lireAcces(formData, sens);
  if (acces !== null && "erreur" in acces) {
    return acces;
  }

  const delai = lireDelai(formData);
  if (delai !== null && typeof delai !== "number") {
    return delai;
  }

  return {
    titre: texte(formData, "titre"),
    critere: texte(formData, "critere"),
    marcheASuivre: texte(formData, "marcheASuivre") || null,
    lien: texte(formData, "lien") || null,
    risque: lireRisque(formData),
    acteur,
    controleur,
    saisie,
    delai,
    responsable: texte(formData, "responsable") || null,
    nature,
    sens,
    acces,
    remplaceePar: texte(formData, "remplaceePar") || null,
  };
}

/**
 * Ouvre ou referme le droit des startups de compléter un modèle. Refermer ne supprime
 * rien : les étapes restent en base, l'assemblage les écarte avec leur raison, et
 * rouvrir les rend à l'identique.
 */
export async function basculerAutorisationDesStartups(
  _etat: EtatModele | null,
  formData: FormData,
): Promise<EtatModele> {
  await requireOperateur();

  const modele = lireModele(formData);
  if (modele === null) {
    return { erreur: "Aucun modèle n'a été choisi. Rechargez la page." };
  }

  return rendu(await basculerAutorisation(modele, formData.get("autorise") === "oui"));
}

export async function ajouterEtapeAuModele(
  _etat: EtatModele | null,
  formData: FormData,
): Promise<EtatModele> {
  await requireOperateur();

  const modele = lireModele(formData);
  // Sans nettoyage : une clé de profil est une chaîne libre, et la raccourcir rangerait
  // l'étape sous un modèle qu'aucun profil ne lit.
  const proprietaire = String(formData.get("proprietaire") ?? "");
  if (modele === null || !proprietaire) {
    return { erreur: "Aucun modèle n'a été choisi. Rechargez la page." };
  }

  const etape = lireEtape(formData);
  if ("erreur" in etape) {
    return etape;
  }

  return rendu(await ajouterEtape(proprietaire, modele, etape));
}

export async function modifierEtapeDuModele(
  _etat: EtatModele | null,
  formData: FormData,
): Promise<EtatModele> {
  await requireOperateur();

  const etapeId = texte(formData, "etapeId");
  if (!etapeId) {
    return { erreur: "Aucune étape n'a été choisie. Rechargez la page." };
  }

  const etape = lireEtape(formData);
  if ("erreur" in etape) {
    return etape;
  }

  return rendu(await modifierEtape(etapeId, etape));
}

export async function retirerEtapeDuModele(
  _etat: EtatModele | null,
  formData: FormData,
): Promise<EtatModele> {
  await requireOperateur();

  const etapeId = texte(formData, "etapeId");
  if (!etapeId) {
    return { erreur: "Aucune étape n'a été choisie. Rechargez la page." };
  }

  return rendu(await retirerEtape(etapeId));
}

export async function creerUnModeleLibre(
  _etat: EtatModele | null,
  formData: FormData,
): Promise<EtatModele> {
  await requireOperateur();

  const resultat = await creerModeleLibre(texte(formData, "nom"));
  if (!resultat.ok) {
    return { erreur: resultat.erreur };
  }

  redirect(cheminDuModeleLibre(resultat.id));
}

export async function supprimerUnModeleLibre(
  _etat: EtatModele | null,
  formData: FormData,
): Promise<EtatModele> {
  await requireOperateur();

  const modeleId = texte(formData, "modeleLibre");
  if (!modeleId) {
    return { erreur: "Aucun modèle n'a été choisi. Rechargez la page." };
  }

  const resultat = await supprimerModeleLibre(modeleId);
  if (!resultat.ok) {
    return { erreur: resultat.erreur };
  }

  redirect("/modeles");
}
