import type { ResultatDExecution } from "@/lib/execution";

/**
 * Les phrases du bloc de lancement, sorties de l'écran pour être relues.
 *
 * Rien ne rend cet écran dans les tests, et c'est le bloc qui promet le plus : ce qui
 * part et ce qui ne part pas, ce qui bouge et ce qui ne bouge pas, ce qui ne sera plus
 * revérifié au lancement. Une phrase fausse s'y lit juste avant le clic qui écrit.
 *
 * La règle de rédaction n'est pas celle des commentaires du dépôt : un texte d'écran dit
 * ce qui va se passer, jamais par quel rouage. Le pourquoi reste dans le code, où il est
 * déjà.
 */

function pluriel(nombre: number, singulier: string, pluriel: string): string {
  return nombre > 1 ? pluriel : singulier;
}

export const LIBELLE_LANCEMENT = {
  titre: { simulation: "Lancer une simulation", reel: "Lancer l'exécution" },
  bouton: {
    simulation: "Lancer la simulation",
    reel: "Lancer l'exécution",
    enCours: { simulation: "Simulation…", reel: "Exécution…" },
  },
  simulation: {
    titre: "Rien ne partira",
    description:
      "Les actions ne sont pas autorisées sur ce serveur : ce bouton n'écrira rien sur les systèmes couverts. Seules partent les relectures d'état, et elles ne font que lire. Les étapes prêtes resteront à faire et leur état ne bougera pas ; le journal, lui, dira étape par étape ce qui aurait été appelé.",
  },
  reel: {
    titre: "Les actions sont autorisées",
    description:
      "Ce bouton écrira réellement sur les systèmes couverts, étape par étape. Si l'exécution s'interrompt, ce qu'elle laisse derrière elle est ce qu'on sait le mieux reprendre.",
  },
  /**
   * Ce qui se lit avant le clic sur les deux serveurs : la vérification part aussi en
   * simulation, et son refus d'écrire sur un état inattendu ne dépend pas non plus de
   * l'autorisation.
   */
  verification:
    "Avant d'agir, l'outil relit l'état des étapes que le système concerné permet de relire. Une étape déjà en place est terminée sans appel, sauf si elle attend un contrôle. Une étape dont l'état ne correspond pas à l'état attendu n'est pas exécutée. Les étapes issues d'un modèle ne sont pas relues, vérifiez-les vous-même.",
  /**
   * Les termes vivent hors de ce que l'outil confronte au lancement, si bien qu'un
   * terme changé depuis ne fera rien refuser. La phrase dit donc quand les lire, et
   * non ce qui les tient hors de la confrontation.
   */
  termes:
    "Ce plan pose des termes. Ils ne seront pas revérifiés au lancement. Lisez-les maintenant.",
  masse: {
    aucune:
      "Aucune étape de ce plan ne peut être faite par l'outil lui-même. Le lancement s'arrêtera après les relectures d'état qu'il sait faire.",
    /** Le plafond au-delà duquel l'exécution réclame une seconde parole. */
    quelques: (executables: number, seuil: number) =>
      `${executables} ${pluriel(executables, "étape", "étapes")} de ce plan ${pluriel(executables, "porte", "portent")} un geste que l'outil fait lui-même, pour un plafond de ${seuil}.`,
  },
  relecture: (executables: number) =>
    `J'ai relu les ${executables} étapes que cette exécution toucherait, et j'en réponds.`,
} as const;

/**
 * Ce qu'un lancement a fait, dit à celui qui vient de le lancer.
 *
 * Le décompte des étapes terminées ne dit pas comment elles l'ont été hors simulation :
 * il réunit celles que la vérification a trouvées déjà en place et celles qu'un appel
 * vient de faire. Les annoncer toutes « sans appel d'écriture » démentait les appels
 * annoncés dans la même phrase.
 *
 * En simulation, la page n'a rien à montrer d'elle-même : aucune étape prête n'a changé
 * d'état, et sans cette phrase le lancement passerait pour un clic sans effet.
 */
export function compteRendu({
  simulation,
  executees,
  soldees,
  echecs,
}: ResultatDExecution): string {
  const echec = echecs === 0 ? "" : ` ${echecs} ${pluriel(echecs, "étape", "étapes")} en échec.`;

  if (simulation) {
    return `Simulation, rien n'a été écrit. ${soldees} ${pluriel(soldees, "étape terminée", "étapes terminées")} par la vérification, sans aucun appel d'écriture. Les étapes prêtes restent à faire. Le journal liste, étape par étape, les appels simulés.${echec}`;
  }

  return `${executees} ${pluriel(executees, "appel parti", "appels partis")} vers les systèmes couverts. ${soldees} ${pluriel(soldees, "étape terminée", "étapes terminées")} en tout, y compris celles déjà en place.${echec}`;
}

/**
 * Les phrases d'un passage qui s'est arrêté après avoir commencé à agir.
 *
 * Le compte rendu juste au-dessus donne des nombres arrêtés en cours de route, et personne
 * ne relance un plan sans savoir que son état n'a pas été reposé.
 */
export const LIBELLE_PASSAGE_INCOMPLET = {
  titre: "Exécution interrompue avant la fin",
  raison: (erreur: string) => `Une écriture a échoué en cours de passage : ${erreur}`,
  suite:
    "Les étapes que ce passage n'a pas atteintes gardent leur état, et l'état du plan n'a pas été reposé.",
} as const;

/**
 * Les phrases de la clé remise, qui ne se lira qu'une fois.
 *
 * Elles portent la promesse la plus dangereuse de cet écran, et c'est la seule fois où
 * l'écran est le dernier endroit au monde à dire quelque chose : ni cette base, ni le
 * journal, ni le service qui l'a émise ne gardent la clé. Une phrase qui laisserait
 * croire qu'on la retrouvera ailleurs, ou qu'un jeton se reprend, enverrait quelqu'un
 * chercher ce qui n'existe pas au lieu de recopier ce qu'il a sous les yeux.
 */
export const LIBELLE_REMISE = {
  titre: "Clé à copier maintenant",
  unSeulAffichage:
    "Cette clé ne s'affiche qu'une fois. Ni l'outil, ni son journal, ni le service qui l'a émise ne la conservent.",
  aRemettre:
    "Copiez-la, puis remettez-la à son détenteur par un canal qui ne la conserve pas. Ne la mettez ni dans un ticket, ni dans une discussion d'équipe, ni dans un fichier partagé.",
  perdue:
    "Si elle est perdue, émettez un nouveau jeton. Le précédent restera valable jusqu'à son terme, sans révocation possible.",
  cle: "La clé à remettre",
  /**
   * Le bloc est remplacé et non effacé : une disparition muette ferait chercher où la clé
   * est passée, et conclure qu'elle est ailleurs.
   */
  disparue: {
    titre: "Clé perdue",
    texte:
      "Vous avez quitté cette page et la clé n'est plus lisible. Émettez un nouveau jeton. Le précédent restera valable jusqu'à son terme, sans révocation possible.",
  },
  registre: (identifiant: string) =>
    `Ce jeton est inscrit sous « ${identifiant} » dans les comptes de service, sans sa clé.`,
  echec: {
    titre: "Ce jeton n'a pas d'entrée dans les comptes de service",
    raison: (erreur: string) =>
      `Le jeton a bien été émis, et il vivra jusqu'à son terme. Mais sa fiche n'a pas pu s'écrire ici : ${erreur}`,
    seuleCopie:
      "Voici la seule copie du jeton. Copiez-le avec la clé dans le coffre de l'équipe. Sans lui, il ne restera aucune trace de son émission, de son détenteur ni de son terme.",
    jeton: "Le jeton chiffré, à recopier lui aussi",
  },
} as const;
