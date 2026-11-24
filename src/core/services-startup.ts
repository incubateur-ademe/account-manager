import type { Nommage } from "@/core/acces";
import { autoriseUneRevocation, type MethodeRapprochement } from "@/core/rapprochement";
import { type RattachementManuel, startupsEffectives } from "@/core/rattachement-startup";

export interface RessourceLue {
  id: string;
  provider: string;
  label: string;
  url: string | null;
  parentId: string | null;
}

export interface RattachementLu {
  id: string;
  resourceId: string;
  createdAt: Date;
}

export interface AccesLu {
  resourceId: string;
  role: string;
  firstSeenAt: Date;
  compte: {
    id: string;
    handle: string;
    matchMethod: MethodeRapprochement;
    personne: {
      username: string;
      fullname: string;
      startups: readonly string[];
      rattachementsManuels: readonly RattachementManuel[];
    } | null;
    compteDeService: string | null;
  };
}

/** Qui tient un accès : une personne, un compte de service déclaré, ou personne. */
export type Titulaire =
  | { type: "personne"; username: string; fullname: string; horsEquipe: boolean }
  | { type: "compte-de-service"; libelle: string }
  | { type: "isole" };

export interface RessourceTenue {
  libelle: string;
  url: string | null;
}

/** Un compte et un rôle, avec toutes les ressources de la startup où il le tient. */
export interface LigneDAccesDeStartup {
  titulaire: Titulaire;
  compte: string;
  rattachement: MethodeRapprochement;
  role: string;
  ressources: readonly RessourceTenue[];
  /** Le plus ancien constat parmi ces ressources. */
  constateDepuis: Date;
}

export interface RessourceRattachee {
  rattachementId: string;
  libelle: string;
  url: string | null;
  rattacheeLe: Date;
}

export interface ServicesDUnSysteme {
  provider: string;
  systeme: string;
  rattachees: readonly RessourceRattachee[];
  acces: readonly LigneDAccesDeStartup[];
}

const comparer = (a: string, b: string): number => a.localeCompare(b, "fr");

function nomDeLaLigne({ titulaire, compte }: LigneDAccesDeStartup): string {
  switch (titulaire.type) {
    case "personne":
      return titulaire.fullname;
    case "compte-de-service":
      return titulaire.libelle;
    case "isole":
      return compte;
  }
}

/**
 * Ce que porte chaque système pour une startup : les ressources qu'un opérateur lui a
 * rattachées, et les accès vivants sur elles et sur leurs contenus.
 *
 * Un contenant rattaché couvre ses contenus sans que ceux-ci soient rattachés un à un :
 * c'est ce qui fait qu'une application Scalingo créée après le rattachement de son
 * projet apparaît ici sans geste de plus. `ressources` peut donc en porter davantage
 * que ce qui est couvert, et seul ce qui l'est compte.
 *
 * Une ligne par compte et par rôle, et non par accès : le compte propriétaire de toutes
 * les applications d'un projet y occupe une ligne, pas une par application.
 */
export function assemblerLesServices(entree: {
  ghid: string;
  rattachements: readonly RattachementLu[];
  ressources: readonly RessourceLue[];
  acces: readonly AccesLu[];
  aujourdHui: Date;
  nommage: Nommage;
}): ServicesDUnSysteme[] {
  const { ghid, rattachements, ressources, acces, aujourdHui, nommage } = entree;
  const parId = new Map(ressources.map((ressource) => [ressource.id, ressource]));
  const rattacheesIci = new Set(rattachements.map((rattachement) => rattachement.resourceId));

  const couvertes = new Map(
    ressources
      .filter(
        (ressource) =>
          rattacheesIci.has(ressource.id) ||
          (ressource.parentId !== null && rattacheesIci.has(ressource.parentId)),
      )
      .map((ressource) => [ressource.id, ressource]),
  );

  type LigneEnCours = Omit<LigneDAccesDeStartup, "ressources"> & { ressources: RessourceTenue[] };
  type Cumul = { rattachees: RessourceRattachee[]; acces: Map<string, LigneEnCours> };
  const parSysteme = new Map<string, Cumul>();
  const systeme = (provider: string): Cumul => {
    const existant = parSysteme.get(provider);
    if (existant) {
      return existant;
    }
    const neuf: Cumul = { rattachees: [], acces: new Map() };
    parSysteme.set(provider, neuf);
    return neuf;
  };

  for (const rattachement of rattachements) {
    const ressource = parId.get(rattachement.resourceId);
    if (ressource === undefined) {
      continue;
    }
    systeme(ressource.provider).rattachees.push({
      rattachementId: rattachement.id,
      libelle: ressource.label,
      url: ressource.url,
      rattacheeLe: rattachement.createdAt,
    });
  }

  for (const unAcces of acces) {
    const ressource = couvertes.get(unAcces.resourceId);
    if (ressource === undefined) {
      continue;
    }
    const { personne, compteDeService } = unAcces.compte;
    const titulaire: Titulaire =
      personne !== null
        ? {
            type: "personne",
            username: personne.username,
            fullname: personne.fullname,
            horsEquipe: !startupsEffectives(
              personne.startups,
              personne.rattachementsManuels,
              aujourdHui,
            ).includes(ghid),
          }
        : compteDeService !== null
          ? { type: "compte-de-service", libelle: compteDeService }
          : { type: "isole" };

    const lignes = systeme(ressource.provider).acces;
    const cle = `${unAcces.compte.id}|${unAcces.role}`;
    const tenue = { libelle: ressource.label, url: ressource.url };
    const existante = lignes.get(cle);
    if (existante) {
      existante.ressources.push(tenue);
      if (unAcces.firstSeenAt < existante.constateDepuis) {
        existante.constateDepuis = unAcces.firstSeenAt;
      }
      continue;
    }
    lignes.set(cle, {
      titulaire,
      compte: unAcces.compte.handle,
      rattachement: unAcces.compte.matchMethod,
      role: nommage.role(ressource.provider, unAcces.role),
      ressources: [tenue],
      constateDepuis: unAcces.firstSeenAt,
    });
  }

  return [...parSysteme]
    .map(([provider, { rattachees, acces: lignes }]) => ({
      provider,
      systeme: nommage.systeme(provider),
      rattachees: rattachees.sort((a, b) => comparer(a.libelle, b.libelle)),
      acces: [...lignes.values()]
        .map((ligne) => ({
          ...ligne,
          ressources: ligne.ressources.sort((a, b) => comparer(a.libelle, b.libelle)),
        }))
        .sort(
          (a, b) =>
            comparer(nomDeLaLigne(a), nomDeLaLigne(b)) ||
            comparer(a.compte, b.compte) ||
            comparer(a.role, b.role),
        ),
    }))
    .sort((a, b) => comparer(a.systeme, b.systeme));
}

export interface AccesDUnMembre {
  /** Ce qu'il tient sur les ressources de la startup, un système par ligne. */
  ici: readonly {
    systeme: string;
    roles: readonly string[];
    /** Les méthodes sans preuve par lesquelles ses comptes d'ici lui sont rattachés. */
    incertains: readonly MethodeRapprochement[];
  }[];
  /** Les autres systèmes où il garde un compte vivant, sans rien y tenir pour la startup. */
  ailleurs: readonly string[];
}

/**
 * Ce que chaque personne tient pour la startup, et les systèmes où elle garde un compte
 * sans rien y tenir pour elle.
 *
 * `comptesVivants` porte, par identifiant, le nom de chaque système où la personne a un
 * compte vivant, sous le même nommage que `services`. Un système présent des deux côtés
 * ne se lit qu'ici : la ligne dit ce qu'elle tient pour la startup, pas qu'elle ne tient
 * rien d'autre sur ce système.
 */
export function accesDesMembres(
  services: readonly ServicesDUnSysteme[],
  comptesVivants: ReadonlyMap<string, readonly string[]>,
): Map<string, AccesDUnMembre> {
  type Ligne = { systeme: string; roles: Set<string>; incertains: Set<MethodeRapprochement> };
  const ici = new Map<string, Map<string, Ligne>>();

  for (const service of services) {
    for (const ligne of service.acces) {
      if (ligne.titulaire.type !== "personne") {
        continue;
      }
      const parSysteme = ici.get(ligne.titulaire.username) ?? new Map<string, Ligne>();
      const cumul = parSysteme.get(service.systeme) ?? {
        systeme: service.systeme,
        roles: new Set<string>(),
        incertains: new Set<MethodeRapprochement>(),
      };
      cumul.roles.add(ligne.role);
      if (!autoriseUneRevocation(ligne.rattachement)) {
        cumul.incertains.add(ligne.rattachement);
      }
      parSysteme.set(service.systeme, cumul);
      ici.set(ligne.titulaire.username, parSysteme);
    }
  }

  const resultat = new Map<string, AccesDUnMembre>();
  for (const username of new Set([...ici.keys(), ...comptesVivants.keys()])) {
    const tenus = ici.get(username) ?? new Map<string, Ligne>();
    resultat.set(username, {
      ici: [...tenus.values()]
        .map(({ systeme, roles, incertains }) => ({
          systeme,
          roles: [...roles].sort(comparer),
          incertains: [...incertains].sort(comparer),
        }))
        .sort((a, b) => comparer(a.systeme, b.systeme)),
      ailleurs: [...new Set(comptesVivants.get(username) ?? [])]
        .filter((systeme) => !tenus.has(systeme))
        .sort(comparer),
    });
  }
  return resultat;
}

const horsDeLEquipe = ({ titulaire }: LigneDAccesDeStartup): boolean =>
  titulaire.type === "isole" || (titulaire.type === "personne" && titulaire.horsEquipe);

export interface AccesAVerifier extends LigneDAccesDeStartup {
  systeme: string;
}

/**
 * Les accès d'une startup en deux lots : ceux que tient quelqu'un qui n'est pas de son
 * équipe, personne rattachée ailleurs ou compte que personne ne porte, puis les autres,
 * système par système.
 *
 * Une ligne ne figure que dans un lot. Un système dont tous les accès sont à vérifier
 * reste dans le second, vide : il porte encore ses ressources rattachées et la date de
 * sa collecte, et le retirer le ferait passer pour un système que la startup n'a pas.
 */
export function repartirLesAcces(services: readonly ServicesDUnSysteme[]): {
  aVerifier: AccesAVerifier[];
  parSysteme: ServicesDUnSysteme[];
} {
  return {
    aVerifier: services.flatMap((service) =>
      service.acces.filter(horsDeLEquipe).map((ligne) => ({ ...ligne, systeme: service.systeme })),
    ),
    parSysteme: services.map((service) => ({
      ...service,
      acces: service.acces.filter((ligne) => !horsDeLEquipe(ligne)),
    })),
  };
}

/**
 * Qui tient un accès aux ressources de la startup sans être de son équipe : les
 * personnes rattachées ailleurs, et les comptes que personne ne porte.
 */
export function signauxDesServices(services: readonly ServicesDUnSysteme[]): {
  horsEquipe: number;
  isoles: number;
} {
  const horsEquipe = new Set<string>();
  const isoles = new Set<string>();

  for (const service of services) {
    for (const { titulaire, compte } of service.acces) {
      if (titulaire.type === "personne" && titulaire.horsEquipe) {
        horsEquipe.add(titulaire.username);
      }
      if (titulaire.type === "isole") {
        isoles.add(`${service.provider}|${compte}`);
      }
    }
  }

  return { horsEquipe: horsEquipe.size, isoles: isoles.size };
}

const LONGUEUR_MINIMALE = 4;

function sansAccents(texte: string): string {
  return texte
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

function mots(texte: string): string[] {
  return sansAccents(texte)
    .split(/[^a-z0-9]+/u)
    .filter((mot) => mot.length > 0);
}

export interface GroupeDeRessources {
  systeme: string;
  ressources: readonly { id: string; libelle: string }[];
}

/**
 * Les ressources restreintes au système choisi et aux libellés qui contiennent le texte
 * saisi, n'importe où : un groupe Scaleway commence toujours par « Groupe », et la saisie
 * au clavier d'une liste déroulante, qui ne regarde que le début, ne le retrouve pas.
 *
 * Un système vide vaut tous les systèmes. Un groupe sans résultat disparaît.
 */
export function filtrerLesRessources(
  groupes: readonly GroupeDeRessources[],
  filtre: { systeme: string; recherche: string },
): GroupeDeRessources[] {
  const cherche = sansAccents(filtre.recherche.trim());
  return groupes
    .filter(({ systeme }) => filtre.systeme === "" || systeme === filtre.systeme)
    .map((groupe) => ({
      ...groupe,
      ressources: groupe.ressources.filter(({ libelle }) => sansAccents(libelle).includes(cherche)),
    }))
    .filter(({ ressources }) => ressources.length > 0);
}

/**
 * Les ressources dont un mot du libellé commence par un mot du nom ou de l'identifiant de
 * la startup : « Suivi de friche » retrouve « Équipe friches », qu'une égalité stricte
 * manquerait pour un pluriel.
 *
 * Une ressemblance, comme `HEURISTIC` pour un compte, et traitée de même : elle se propose
 * et ne s'applique jamais d'office. Un mot de moins de quatre lettres ne suffit pas, il
 * rapprocherait « La Base » de toute base de données.
 *
 * Écartées : ce qui est déjà rattaché à une startup, ce qu'un contenant rattaché ici
 * couvre déjà, et le contenu d'un contenant lui-même suggéré, qu'il suffit de prendre.
 */
export function suggererRessources(entree: {
  startup: { ghid: string; name: string };
  ressources: readonly RessourceLue[];
  rattacheesQuelquePart: ReadonlySet<string>;
}): RessourceLue[] {
  const { startup, ressources, rattacheesQuelquePart } = entree;
  const cherches = [
    ...new Set(
      [...mots(startup.name), ...mots(startup.ghid)].filter(
        (mot) => mot.length >= LONGUEUR_MINIMALE,
      ),
    ),
  ];

  const ressemble = (ressource: RessourceLue): boolean =>
    mots(ressource.label).some((mot) => cherches.some((cherche) => mot.startsWith(cherche)));
  const libre = (ressource: RessourceLue): boolean =>
    !rattacheesQuelquePart.has(ressource.id) &&
    (ressource.parentId === null || !rattacheesQuelquePart.has(ressource.parentId));

  const candidates = ressources.filter((ressource) => libre(ressource) && ressemble(ressource));
  const suggerees = new Set(candidates.map((ressource) => ressource.id));

  return candidates
    .filter((ressource) => ressource.parentId === null || !suggerees.has(ressource.parentId))
    .sort((a, b) => comparer(a.provider, b.provider) || comparer(a.label, b.label));
}
