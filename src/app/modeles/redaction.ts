/**
 * Ce que les écrans des modèles promettent.
 *
 * Trois phrases s'y disaient déjà deux fois chacune, dans des termes voisins : l'effet
 * d'une modification sur les plans déjà calculés, le sort des étapes qu'une
 * autorisation fermée neutralise, et ce qu'un modèle sans startup connue devient. Une
 * promesse qui existe en deux exemplaires finit par ne plus être tenue qu'à moitié.
 */

import type { AccesDEtape } from "@/core/acces-modele";
import type { Acteur } from "@/core/dossier";
import { LIBELLE_ACTEUR } from "@/core/libelle-dossier";

const CAUSE_ORPHELIN = (identifiant: "leur identifiant" | "cet identifiant"): string =>
  `Aucune collecte du référentiel des startups n'a rendu ${identifiant}.`;

/** L'accès d'une étape, en une ligne. */
export function accesLisible(acces: AccesDEtape, scopeSaisi: string): string {
  if (acces.sens === "EXIT") {
    return acces.systeme === null
      ? "Accès à retirer sur tous les systèmes"
      : `Accès à retirer sur ${acces.systeme}`;
  }

  const scope = acces.scope === null ? "scope à choisir" : scopeSaisi.trim().replace(/\n/g, ", ");
  const echeance = acces.expiresInDays === undefined ? "" : `${acces.expiresInDays} jours`;
  return `Accès à ouvrir : ${[acces.systeme, scope, echeance].filter((x) => x !== "").join(", ")}`;
}

export const MODELE = {
  /** Ce qu'une modification fait, et ce qu'elle ne fait pas, aux plans qui existent. */
  effetSurLesPlans:
    "Modifier un modèle ne change aucun plan déjà calculé. Un brouillon devient obsolète, recalculez-le. Un plan confirmé garde ses étapes jusqu'à ce que vous le recalculiez, et signale celles qui lui manquent.",

  /**
   * Ce que devient une étape de startup quand l'incubateur ferme le moment. Le nombre
   * est obligatoire : refermer ne supprime rien, et sans lui des étapes déclarées
   * cesseraient d'être demandées sans que personne ne l'apprenne.
   */
  neutralisees: (nombre: number, ou: "ici" | "par des startups"): string => {
    const pluriel = nombre > 1;
    return (
      `${nombre} étape${pluriel ? "s" : ""} déclarée${pluriel ? "s" : ""} ${ou} ` +
      `${pluriel ? "sont neutralisées" : "est neutralisée"} ; ` +
      `${pluriel ? "elles restent" : "elle reste"} en base et ` +
      `${pluriel ? "n'entrent" : "n'entre"} dans aucun plan. ` +
      `Rouvrir l'autorisation ${pluriel ? "les rend" : "la rend"} à l'identique.`
    );
  },

  /**
   * Ce qui manque quand aucune étape de départ n'attend de second regard, et le geste
   * qui le pose. La cause n'a pas sa place ici, un texte d'écran disant quoi faire.
   */
  secondRegard: {
    titre: "Aucune étape de sortie n'est contrôlée au départ",
    quoiFaire:
      "La personne concernée peut déclarer seule ses propres étapes. Ajoutez un contrôleur aux étapes de sortie qui lui sont confiées.",
  },

  libres: {
    nom: "Par exemple « Changement d'équipe ». Vous ajouterez ses étapes à l'écran suivant.",
    aucun: "Aucun modèle libre n'est déclaré.",
    suppression: (complements: number): string =>
      "Ce modèle et ses étapes disparaîtront sans retour" +
      (complements === 0
        ? ". "
        : `, avec ${complements} complément${complements > 1 ? "s" : ""} de startup ou de profil. `) +
      "Les dossiers qui l'appliquent gardent leur plan, qui ne pourra plus être recalculé.",
  },

  systemeVide: {
    titre: (moments: readonly string[]): string =>
      `Modèle ${moments.join(" et ")} de l'incubateur sans étape`,
    quoiFaire: (arriveeVide: boolean): string =>
      arriveeVide
        ? "Déclarez au moins une étape. Une arrivée ne peut pas être préparée tant que son modèle est vide."
        : "Déclarez au moins une étape. Un départ préparé maintenant ne contiendra aucune étape de l'incubateur.",
  },

  orphelins: {
    plusieurs: `Les plans déjà calculés gardent leurs étapes. ${CAUSE_ORPHELIN("leur identifiant")} Ils ne sont accessibles que depuis cette liste.`,
    seul: `${CAUSE_ORPHELIN("cet identifiant")} Redéclarez ces étapes sous le bon identifiant, puis retirez celles-ci.`,
  },

  profils: {
    portee:
      "Étapes ajoutées aux dossiers qui portent ce profil. Une étape déjà demandée par l'incubateur n'est pas répétée.",
    porteeDeLaBase:
      "Étapes ajoutées à toute arrivée, et aux départs qui reprennent ce profil. Une étape déjà demandée par l'incubateur n'est pas répétée.",
    aucun: "Aucun profil n'est déclaré dans le fichier de politique.",
    illisible:
      "Le fichier de politique n'a pas pu être lu. Corrigez-le, puis redémarrez le serveur pour retrouver les profils.",
    detache:
      "Ces étapes ne s'appliquent plus qu'aux dossiers ouverts avec ce profil. Redéclarez-les sous le bon profil, puis retirez celles-ci.",
    detaches:
      "Leurs étapes ne s'appliquent plus qu'aux dossiers ouverts avec ces profils. Redéclarez-les sous le bon profil, puis retirez celles-ci.",
  },

  champs: {
    accesAOuvrir:
      "Facultatif. L'outil propose de l'ouvrir quand le modèle est appliqué. Réservé à une étape d'opérateur sans contrôleur, sans autre réglage que le titre, le critère et le risque.",
    accesARetirer:
      "Facultatif. Les accès de la personne à retirer se choisissent quand le modèle est appliqué. Réservé à une étape d'opérateur sans contrôleur, sans autre réglage que le titre, le critère et le risque.",
    accesScope: "Une clé et sa valeur par ligne, sous la forme « clé: valeur ».",
    accesEcheance: "Facultatif. Laissez vide pour un accès sans date de fin.",
    titre: "Deux étapes au titre identique ne comptent qu'une fois dans un plan.",
    critere: "Obligatoire. Critère à vérifier avant de cocher.",
    acteur: "Quel que soit ce choix, un opérateur pourra toujours cocher à sa place.",
    controleur: (memeRole: boolean): string =>
      memeRole
        ? "Sans ce contrôle, l'étape n'est pas terminée et le dossier ne peut pas être clos. Le même rôle des deux côtés exigera deux opérateurs différents, sur n'importe quel dossier."
        : "Sans ce contrôle, l'étape n'est pas terminée et le dossier ne peut pas être clos.",
    /**
     * Le contrôle qu'un changement d'acteur vient de rendre impossible, et que le
     * formulaire retire donc de lui-même. Sans cette phrase, le retrait passe pour une
     * valeur qui bouge toute seule, et l'étape s'enregistre sans le regard qu'on
     * croyait lui avoir posé.
     */
    controleurRetire: (controleur: Acteur, acteur: Acteur): string =>
      `Le contrôle par ${LIBELLE_ACTEUR[controleur]} a été retiré. Il ne s'applique pas à une étape faite par ${LIBELLE_ACTEUR[acteur]}. Choisissez-en un autre, ou laissez cette étape sans contrôle.`,

    /**
     * Ce qui remplace la case « sans cette valeur » tant qu'aucun libellé n'est saisi.
     * Le serveur ne garde aucune saisie sans libellé, donc la case n'y changerait rien :
     * offerte quand même, elle se décoche sous le doigt puis revient cochée au
     * rechargement, ce qui est exactement le geste d'un réglage qui ne prend pas.
     */
    saisieSansValeur:
      "Aucune valeur n'est demandée au moment de cocher. Pour en demander une, donnez un libellé à gauche.",

    delai:
      "Facultatif. Nombre de jours après l'arrivée ou le départ. Un nombre négatif compte les jours avant.",
    responsable: "Facultatif. Une fonction, jamais un nom. Laissez vide pour l'opérateur.",
    nature: "Une notification se coche quand la demande est faite, pas quand le message part.",
    sens: "Choisissez « entrée » si l'étape ouvre un accès, « sortie » si elle en retire un, « neutre » sinon.",
    remplaceePar:
      "Facultatif. Automatisation ou changement qui rendra cette étape inutile. N'apparaît pas dans les plans.",

    saisieLibelle: "Valeur demandée au moment de cocher",
    saisie:
      "Facultatif. Libellé du champ à remplir, par exemple « Date de signature ». Laissez vide si cocher suffit.",
  },

  saisieIllisible:
    "La valeur demandée est illisible en base. Aucun plan calculé aujourd'hui ne retiendrait cette étape. Réécrivez-la ci-dessous, ou videz son libellé.",

  accesIllisible:
    "L'accès de cette étape est illisible en base. Aucun plan calculé aujourd'hui ne retiendrait cette étape. Choisissez-en un autre ci-dessous, ou retirez-le.",

  /** La même, lue depuis la fiche d'une startup, où cette étape ne s'édite pas. */
  saisieIllisibleALIncubateur:
    "La valeur demandée est illisible en base. Aucun plan calculé aujourd'hui ne retiendrait cette étape. Réécrivez-la depuis le modèle de l'incubateur.",

  /**
   * Ce que devient une étape de startup dont l'incubateur demande déjà le geste. Le
   * second regard perdu se dit : c'est la seule chose que l'exemplaire retenu ne
   * reprend pas, et rien d'autre sur cet écran ne le montrerait.
   */
  dejaDemandee: (titre: string, sansControle: boolean): string =>
    `« ${titre} » est déjà demandée par l'incubateur${sansControle ? ", sans le contrôle prévu ici" : ""}. Seul son exemplaire entre dans les plans.`,

  /** Ce qu'un plan porte en plus des étapes que cet écran montre. */
  ceQuUnPlanAjoute:
    "Le plan d'un dossier réunit ces étapes, celles de ses profils, celles des autres startups de la personne et celles des systèmes.",
} as const;

/** Un délai signé, compté depuis la date d'effet du dossier. */
export function delaiLisible(delai: number): string {
  if (delai === 0) {
    return "le jour même";
  }
  const jours = Math.abs(delai);
  return `${jours} jour${jours > 1 ? "s" : ""} ${delai < 0 ? "avant" : "après"}`;
}
