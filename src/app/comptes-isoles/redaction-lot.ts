const pluriel = (nombre: number) => (nombre > 1 ? "s" : "");

export const LOT_ISOLES = {
  titre: "Traitement groupé",
  colonneSelection: "Sélection",
  proposition: (fullname: string, username: string): string =>
    `Proposition : ${fullname} (${username})`,

  enFile: (nombre: number): string => `${nombre} compte${pluriel(nombre)} sans détenteur confirmé.`,
  filtre: "Système",
  tousLesSystemes: "Tous les systèmes",
  toutCocher: "Tout cocher",
  toutDecocher: "Tout décocher",
  consigne: "Cochez des comptes dans le tableau pour les traiter ensemble.",
  selection: (nombre: number): string =>
    `${nombre} compte${pluriel(nombre)} sélectionné${pluriel(nombre)}.`,

  geste: "Décision",
  confirmer: {
    libelle: "Confirmer la personne proposée",
    aide: "Chaque compte est rattaché à la personne affichée sur sa ligne. Il pourra ensuite justifier une révocation.",
    ecartes: (nombre: number): string =>
      `${nombre} compte${pluriel(nombre)} sans proposition unique, à traiter autrement.`,
    bouton: (nombre: number): string => `Confirmer ${nombre} compte${pluriel(nombre)}`,
    enCours: "Confirmation…",
  },
  rattacher: {
    libelle: "Rattacher au même détenteur",
    aide: "Tous les comptes cochés vont à une seule personne ou à un seul compte de service.",
    champ: "Détenteur",
    champAide: "Identifiant d'une personne suivie ou clé d'un compte de service.",
    bouton: (nombre: number): string => `Rattacher ${nombre} compte${pluriel(nombre)}`,
    enCours: "Rattachement…",
  },
  declarer: {
    libelle: "Déclarer des comptes de service",
    aide: "Un compte de service est créé par compte coché, avec une clé et un libellé tirés du système et du compte.",
    ecartes: (nombre: number): string =>
      `${nombre} compte${pluriel(nombre)} d'un système sans connecteur, à traiter autrement.`,
    usage: "Usage",
    usageAide: "Une phrase, reprise sur chaque compte.",
    proprietaire: "Propriétaire",
    proprietaireAide: "Identifiant beta.gouv de qui en répond.",
    revue: "Revue tous les",
    revueAide: "En jours.",
    bouton: (nombre: number): string => `Déclarer ${nombre} compte${pluriel(nombre)}`,
    enCours: "Déclaration…",
  },
  traitement: "Les comptes sont traités l'un après l'autre. Gardez cette page ouverte.",
  confirmation: "Oui, c'est la même personne",

  recapitulatif: (traites: number, total: number): string =>
    `${traites} compte${pluriel(traites)} traité${pluriel(traites)} sur ${total}`,
  journal: "Voir ce lot au journal",

  compteSansNom: "Compte introuvable",
  selectionVide: "Aucun compte n'est coché. Cochez-en au moins un.",
  detenteurVide: "Indiquez à qui rattacher ces comptes.",
  detenteurInconnu: (cible: string): string =>
    `Aucune personne suivie ni aucun compte de service ne porte « ${cible} ». Traitez un premier compte seul pour créer la fiche.`,
  declarationIncomplete: "Indiquez l'usage et le propriétaire.",
  sansPersonne:
    "La personne proposée n'a plus de fiche. Rechargez la page pour voir les propositions à jour.",
  sansConnecteur: "Aucun connecteur ne sert ce système. Traitez ce compte seul.",
  autreSysteme: (cible: string, systeme: string): string =>
    `« ${cible} » est un compte de service ${systeme}. Choisissez un détenteur du même système.`,
  memePersonne: (cible: string): string =>
    `« ${cible} » n'est connue que par ses comptes. Une coupure portera sur tous ceux que vous lui rattachez. Confirmez pour continuer.`,
  memePersonneSeul: (cible: string): string =>
    `« ${cible} » n'est connue que par un autre compte. Traitez celui-ci seul pour confirmer que c'est la même personne.`,
  echecTechnique: "L'écriture a échoué. Le détail est au journal du serveur.",
} as const;
