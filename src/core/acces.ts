import { autoriseUneRevocation, type MethodeRapprochement } from "@/core/rapprochement";

/** Un compte vivant d'une personne et ses accès vivants, tels que la base les rend. */
export interface CompteAvecSesAcces {
  provider: string;
  handle: string;
  matchMethod: MethodeRapprochement;
  grants: readonly {
    role: string;
    firstSeenAt: Date;
    resource: { label: string; url: string | null };
  }[];
}

/** Les noms qu'un écran donne à un système et à ses rôles. */
export interface Nommage {
  systeme: (provider: string) => string;
  role: (provider: string, role: string) => string;
}

export interface LigneDAcces {
  systeme: string;
  compte: string;
  rattachement: MethodeRapprochement;
  ressource: string;
  url: string | null;
  role: string;
  constateDepuis: Date;
}

const comparer = (a: string, b: string): number => a.localeCompare(b, "fr");

/** Une ligne par accès, dans un ordre qui ne change pas d'un affichage à l'autre. */
export function lignesDAcces(
  comptes: readonly CompteAvecSesAcces[],
  nommage: Nommage,
): LigneDAcces[] {
  return comptes
    .flatMap((compte) =>
      compte.grants.map((acces) => ({
        systeme: nommage.systeme(compte.provider),
        compte: compte.handle,
        rattachement: compte.matchMethod,
        ressource: acces.resource.label,
        url: acces.resource.url,
        role: nommage.role(compte.provider, acces.role),
        constateDepuis: acces.firstSeenAt,
      })),
    )
    .sort(
      (a, b) =>
        comparer(a.systeme, b.systeme) ||
        comparer(a.ressource, b.ressource) ||
        comparer(a.role, b.role) ||
        comparer(a.compte, b.compte),
    );
}

export interface ResumeDUnSysteme {
  systeme: string;
  /** Les rôles distincts que la personne y tient. Vide pour un compte qui ne porte aucun accès. */
  roles: readonly string[];
  /** Les comptes rattachés sans preuve, par méthode, qui ne feront jamais couper d'accès. */
  incertains: readonly { methode: MethodeRapprochement; nombre: number }[];
}

/** Ce qu'une personne tient sur chaque système, en une ligne par système. */
export function resumeParSysteme(
  comptes: readonly CompteAvecSesAcces[],
  nommage: Nommage,
): ResumeDUnSysteme[] {
  const parSysteme = new Map<
    string,
    { roles: Set<string>; incertains: Map<MethodeRapprochement, number> }
  >();

  for (const compte of comptes) {
    const systeme = nommage.systeme(compte.provider);
    const resume = parSysteme.get(systeme) ?? { roles: new Set<string>(), incertains: new Map() };
    for (const acces of compte.grants) {
      resume.roles.add(nommage.role(compte.provider, acces.role));
    }
    if (!autoriseUneRevocation(compte.matchMethod)) {
      resume.incertains.set(
        compte.matchMethod,
        (resume.incertains.get(compte.matchMethod) ?? 0) + 1,
      );
    }
    parSysteme.set(systeme, resume);
  }

  return [...parSysteme]
    .map(([systeme, { roles, incertains }]) => ({
      systeme,
      roles: [...roles].sort(comparer),
      incertains: [...incertains].map(([methode, nombre]) => ({ methode, nombre })),
    }))
    .sort((a, b) => comparer(a.systeme, b.systeme));
}
