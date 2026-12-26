import type { ConstatKind } from "./constat";

interface Libelle {
  titre: string;
  explication: string;
  action: string;
}

/**
 * Les libellés se recalculent à l'affichage plutôt que d'être figés en base : un
 * constat est réconcilié à chaque collecte, un texte gravé au moment de l'ouverture
 * décrirait une situation qui a pu changer depuis.
 */
export const LIBELLE_CONSTAT: Record<ConstatKind, Libelle> = {
  EXPIRED_GRANT: {
    titre: "Accès gardé au-delà de son terme",
    explication:
      "Un accès accordé jusqu'à une date est toujours constaté après elle. Il n'est pas retiré automatiquement.",
    action: "Retirer cet accès sur le système, ou le reconduire par un nouveau plan.",
  },
  OVERDUE_MANUAL_ACTION: {
    titre: "Action déclarée faite, sans effet observé",
    explication:
      "Une étape a été déclarée faite, mais la collecte suivante trouve encore le compte après un départ, ou ne le trouve pas après une arrivée.",
    action:
      "Reprendre l'étape sur le système, ou corriger cette déclaration si elle était erronée.",
  },
  SCOPE_EXIT: {
    titre: "Sortie du référentiel des personnes",
    explication:
      "Cette personne a disparu du référentiel des personnes de l'incubateur. L'état de ses accès reste à vérifier.",
    action: "Vérifier ses accès et les couper, puis clore ce constat.",
  },
  SCOPE_ENTRY: {
    titre: "Arrivée non préparée",
    explication:
      "Cette personne est suivie sans qu'aucun plan d'arrivée n'ait été exécuté pour elle. À son départ, l'outil ne saura pas quoi retirer.",
    action: "Préparer son arrivée, ou clore ce constat en indiquant les accès déjà donnés.",
  },
  INACTIVE_STARTUP: {
    titre: "Startups toutes terminées",
    explication:
      "Toutes ses startups sont en phase terminale, mais son échéance ne la signale pas encore comme partie.",
    action: "Confirmer son rattachement réel, ou retirer les accès devenus sans objet.",
  },
  ORPHAN: {
    titre: "Compte d'une personne partie",
    explication:
      "Ce compte est toujours actif sur le système, alors que son détenteur a quitté le référentiel des personnes de l'incubateur. Le rattachement repose sur une preuve.",
    action: "Couper cet accès, puis clore ce constat.",
  },
  UNREGISTERED: {
    titre: "Compte sans détenteur connu",
    explication:
      "Ce compte n'est rattaché à aucune personne suivie ni à aucun compte de service. Le plus souvent, il manque une fiche.",
    action: "Le rattacher à une personne ou à un compte de service, ou créer la fiche qui manque.",
  },
};
