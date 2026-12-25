import { LIBELLE_ROLE_SCALINGO, type RoleScalingo } from "@/connectors/roles-scalingo";

export { LIBELLE_ROLE_SCALINGO, type RoleScalingo };

/** Les deux rôles qu'un geste peut demander, dans l'ordre du moindre pouvoir. */
export const ROLES_DEMANDABLES: readonly Exclude<RoleScalingo, "owner">[] = [
  "limited",
  "collaborator",
];

export function libelleDuRole(role: string): string {
  // `Object.hasOwn` et non un accès direct, pour la raison de `registre.ts:45-48` : un
  // rôle nommé « constructor » rendrait un membre du prototype.
  return Object.hasOwn(LIBELLE_ROLE_SCALINGO, role)
    ? LIBELLE_ROLE_SCALINGO[role as RoleScalingo]
    : role;
}

/**
 * Ce que l'écran Scalingo dit, sorti de l'écran pour être relu.
 *
 * Un projet Scalingo n'a pas de membres : le fournisseur laisse la gestion des
 * utilisateurs au niveau de l'application. L'écran présente donc un regroupement et
 * jamais une appartenance, et c'est la promesse la plus facile à trahir de tout ce lot,
 * parce qu'un titre de groupe suivi d'une liste de personnes ressemble trait pour trait à
 * une liste de membres, et que la personne qui lit cet écran est celle qui décide d'une
 * coupure.
 *
 * La règle de rédaction n'est pas celle des commentaires du dépôt : un texte d'écran dit
 * ce qui peut se faire et ce qui ne peut pas, jamais par quel rouage.
 */
export const MOTS_DE_SCALINGO = {
  parc: {
    titre: "Applications par projet",
    regroupement:
      "Un projet Scalingo regroupe des applications et n'a pas de membres. Les accès se gèrent application par application.",
    horsProjetTitre: "Sans projet",
    horsProjet: "Ces applications n'appartiennent à aucun projet.",
    vide: "Aucune application collectée sur ce système.",
    datation: "Données de la dernière collecte. Chaque date est celle du dernier constat.",
    /**
     * Ce que l'écran dit quand rien de vivant ne porte de date, et rien de plus.
     *
     * Elle ne prétend pas qu'aucune collecte n'a tourné : l'écran ne lit que ce sur quoi
     * une coupure se décide, et la trace d'un run ne dirait pas que ce qui s'affiche en
     * vient, un run non `ok` ne datant rien et un run tronqué laissant le dernier état
     * constaté. Elle ne prétend pas non plus le contraire, et dit laquelle des deux
     * ignorances est la sienne.
     */
    rienDeVivant:
      "Aucun accès ni aucun compte vivant. Soit la collecte n'a jamais tourné, soit elle n'a plus rien trouvé.",
    sansAcces: "Aucun accès vivant constaté sur cette application.",
    collaborateurs: "Voir ses collaborateurs sur Scalingo, nouvelle fenêtre",
  },
  comptes: {
    titre: "Détenteurs d'accès",
    isole: "Ce compte n'est rattaché à personne. Il se traite dans la file des comptes isolés.",
    /**
     * Le refus opposé à une identité déclarée machine, et il n'est pas celui de
     * l'isolement : la file des comptes isolés exclut par construction ce qui porte un
     * compte de service, et l'y envoyer serait envoyer vers une liste où ce compte ne
     * figure pas.
     */
    machine:
      "Ce compte est déclaré comme compte de service. Son rôle ne se change pas ici. Son détenteur, son terme et sa revue se gèrent sur l'écran des comptes de service.",
    invitation: "Invitation en attente",
    vide: "Aucun compte Scalingo au dernier constat.",
    sansAcces: "Le compte existe, sans aucun accès vivant à son nom.",
  },
  role: {
    bouton: "Changer son rôle",
    titreModale: "Changer le rôle sur une application",
    plein:
      "Un collaborateur plein lit les variables d'environnement de l'application, y compris les secrets et les identifiants de ses bases.",
    limite:
      "Un collaborateur limité voit les journaux, les métriques et le redéploiement, mais pas les variables d'environnement.",
    proprietaire:
      "Le propriétaire d'une application ne se change pas ici. Il ne figure pas parmi les collaborateurs et Scalingo ne permet pas de l'en retirer.",
    ressemblance:
      "Ce compte est rattaché sur une ressemblance de nom. Confirmez le rattachement dans la file des comptes isolés avant de changer son rôle.",
    // Le refus opposé à un départ ouvert n'a pas de phrase ici : l'action le rend, le
    // formulaire le rend tel quel, et une seconde rédaction du même refus dériverait de
    // celle qui décide.
    choix: "Le rôle demandé",
    terme: "Échéance, en jours",
    termeAide: "Obligatoire. Le rôle plein est un accès à risque élevé et exige une échéance.",
    justification: "Raison de ce rôle",
    justificationAide: "Elle est journalisée avec votre nom.",
    envoi: "Écrire le brouillon",
    attente: "Écriture…",
    /**
     * La phrase renvoie vers la fiche de la personne sans poser de lien. Ce formulaire
     * vit dans une modale, et un lien qui la quitte perdrait la saisie de qui ne voulait
     * que lire la suite.
     */
    brouillon:
      "Le brouillon est écrit, et rien n'est parti sur Scalingo. Confirmez-le sur la fiche de la personne.",
  },
} as const;
