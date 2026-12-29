import { CONNECTEURS, catalogueDOctroi } from "@/connectors";
import type { CredentialProbe, PlannedStep, SubjectRef } from "@/core/connector";
import { resolveCapability } from "@/core/connector";
import type { GenreDossier } from "@/core/dossier";
import {
  assemblerOctrois,
  handlesSurs,
  type IdentiteConstatee,
  type OctroiCalcule,
  type SystemeOctroyeur,
  verifierProfils,
} from "@/core/octroi";
import type { Profil } from "@/core/policy";
import { clesDeProfils } from "@/core/profils";
import { adresseProuvee } from "@/core/rapprochement";
import { NOMMAGE } from "@/lib/acces";
import { prisma } from "@/lib/db";
import { policy } from "@/lib/policy";
import type { ChoixDeProfils, ProfilOffert } from "@/ui/profils";

/**
 * Ce qu'un connecteur rend quand il ne sait pas décrire l'octroi d'un profil.
 *
 * Le connecteur qui ne l'expose pas n'est pas en panne : chaque accès de profil visant
 * son système sort en étape manuelle portant le runbook du contrat, ce qui est le
 * comportement voulu. Une ligne d'arrivée qui manque est le mode de panne que ce
 * produit existe pour éviter, là où une ligne « à faire à la main, voici la marche à
 * suivre » se traite.
 */
const SANS_ETAPE = (): readonly PlannedStep[] => [];

/**
 * Le catalogue tel que la construction d'un plan d'arrivée le voit : ce que
 * `verifierProfils` demande déjà, plus la voie d'octroi résolue contre les credentials
 * du jour.
 *
 * Il étend celui de la vérification de politique au lieu de le refaire, et c'est le
 * point : un profil que la politique accepte doit produire un plan, et un scope
 * qu'une passe validerait sans l'autre laisserait un fichier valide donner une arrivée
 * qui ne part jamais.
 */
export async function catalogueOctroyeur(): Promise<readonly SystemeOctroyeur[]> {
  const offrants = new Map(catalogueDOctroi().map((systeme) => [systeme.key, systeme]));

  const sondes = await Promise.all(
    CONNECTEURS.map(
      async (connecteur): Promise<[string, readonly CredentialProbe[]]> => [
        connecteur.contract.key,
        await connecteur.probe(),
      ],
    ),
  );
  const parCle = new Map(sondes);

  return CONNECTEURS.flatMap((connecteur) => {
    const { contract } = connecteur;
    const offrant = offrants.get(contract.key);
    if (!offrant) {
      return [];
    }

    return [
      {
        ...offrant,
        capacite: resolveCapability(
          "grant",
          contract.capabilities.grant,
          parCle.get(contract.key) ?? [],
          contract.runbook,
        ),
        planifier: connecteur.planifierOctroi ?? SANS_ETAPE,
      },
    ];
  });
}

/**
 * Les identifiants de la personne dont le socle répond, tels qu'un connecteur les
 * recevra sous `SubjectRef.handles`.
 *
 * Seule lecture d'identités qu'une arrivée fait, et elle ne sert qu'à ça : viser un
 * compte. Ce qui est observé ne dit rien de ce qu'il faut donner, et l'afficher ferait
 * passer un accès existant pour un manque, si bien qu'aucune de ces lignes n'entre
 * dans le plan autrement que comme cible d'un octroi.
 *
 * Une identité rapprochée par ressemblance n'y entre jamais, `handlesSurs` s'en
 * charge : sans identifiant sûr, l'octroi dégrade en manuel chez le connecteur, ce qui
 * manque étant une donnée et non un credential.
 */
async function identifiantsSurs(personId: string): Promise<Readonly<Record<string, string>>> {
  const [personne, identites] = await Promise.all([
    prisma.person.findUnique({ where: { id: personId }, select: { githubLogin: true } }),
    prisma.externalIdentity.findMany({
      where: { personId, vanishedAt: null },
      select: { provider: true, handle: true, matchMethod: true },
    }),
  ]);

  const constatees: readonly IdentiteConstatee[] = identites.map((identite) => ({
    provider: identite.provider,
    handle: identite.handle,
    methode: identite.matchMethod,
    disparue: false,
  }));

  return handlesSurs(personne?.githubLogin, constatees);
}

export interface ProfilsResolus {
  /**
   * Toutes les clés demandées, connues ou non. Les étapes d'un profil vivent en base et
   * se retrouvent par elles : une clé retirée de la politique ne perd que ses accès.
   */
  cles: readonly string[];
  /** Triés par clé, pour qu'un même choix donne le même plan quel que soit l'ordre des cases. */
  profils: readonly Profil[];
  /** Les clés que la politique ne porte pas, ou plus. */
  inconnus: readonly string[];
}

export const AUCUN_PROFIL: ProfilsResolus = { cles: [], profils: [], inconnus: [] };

export function profilsDeLaPolitique(cles: readonly string[]): ProfilsResolus {
  const demandees = clesDeProfils(cles);
  if (demandees.length === 0) {
    return AUCUN_PROFIL;
  }

  const parCle = new Map(policy().profiles.map((profil) => [profil.key, profil]));

  return {
    cles: demandees,
    profils: demandees.flatMap((cle) => parCle.get(cle) ?? []),
    inconnus: demandees.filter((cle) => !parCle.has(cle)),
  };
}

/** Le profil que toute arrivée porte, quand la politique en désigne un. */
export function profilDeBase(): Profil | undefined {
  return policy().profiles.find((profil) => profil.base === true);
}

export const REFUS_POLITIQUE_ILLISIBLE =
  "Le fichier de politique n'a pas pu être lu. Corrigez-le, puis rechargez la page.";

/**
 * Les profils à figer sur un dossier qui s'ouvre, celui de base compris à l'arrivée, ou
 * `null` quand la politique est illisible. Ouvrir quand même figerait un dossier amputé
 * de son profil de base, que rien ne compléterait ensuite.
 */
export function profilsAAppliquer(
  sens: GenreDossier,
  choisis: readonly string[],
): ProfilsResolus | null {
  try {
    const base = sens === "ONBOARDING" ? profilDeBase() : undefined;
    return profilsDeLaPolitique(base ? [...choisis, base.key] : choisis);
  } catch (erreur) {
    console.error("[dossiers] politique illisible, aucun dossier n'est ouvert", erreur);
    return null;
  }
}

/**
 * Les profils tels qu'ils s'offrent au moment d'ouvrir une arrivée, séparés selon que
 * la politique les accepte ou non.
 *
 * La vérification est la même que celle de l'ouverture, faite ici pour que le refus se
 * lise avant le clic plutôt qu'après : un profil dont un accès ne s'applique pas ne
 * produira aucun plan, et le proposer à choisir enverrait droit dans un mur.
 *
 * L'échec de lecture est absorbé, comme sur l'écran des systèmes : la page reste lisible
 * et le formulaire annonce le refus que l'ouverture opposera.
 *
 * Le profil de base sort à part, refusé ou non : il s'applique sans être choisi, et ses
 * refus bloquent toutes les arrivées.
 */
export function profilsOfferts(): ChoixDeProfils {
  try {
    const catalogue = catalogueDOctroi();
    const decrire = (profil: Profil): ProfilOffert => {
      const refus = verifierProfils([profil], catalogue);

      return {
        cle: profil.key,
        libelle: profil.label,
        ouvre: profil.accesses.map((acces) => ({
          systeme: NOMMAGE.systeme(acces.system),
          scope: JSON.stringify(acces.scope),
          echeance:
            acces.expiresInDays === undefined
              ? "sans échéance"
              : `${acces.expiresInDays} jours d'accès`,
        })),
        refus: refus.map(
          (motif) => `accès n°${motif.acces + 1} sur ${motif.systeme} : ${motif.motif}`,
        ),
      };
    };

    const base = profilDeBase();
    const profils = policy()
      .profiles.filter((profil) => profil !== base)
      .map(decrire);

    return {
      etat: "lus",
      base: base ? decrire(base) : null,
      offerts: profils.filter(({ refus }) => refus.length === 0),
      refuses: profils.filter(({ refus }) => refus.length > 0),
    };
  } catch (erreur) {
    console.error("[arrivée] politique illisible, aucun profil n'est proposé", erreur);
    return { etat: "illisible" };
  }
}

/** La personne telle qu'un connecteur la vise : son adresse prouvée et ses identifiants sûrs. */
export async function sujetDeLaPersonne(personId: string, username: string): Promise<SubjectRef> {
  const [handles, fiche] = await Promise.all([
    identifiantsSurs(personId),
    // L'adresse dont le socle répond : un système qui invite sur une adresse plutôt que sur
    // un compte n'a rien à viser tant que la personne n'est pas venue, et c'est justement
    // le cas d'une arrivée.
    prisma.person.findUnique({
      where: { id: personId },
      select: { primaryEmail: true, communicationEmail: true, source: true },
    }),
  ]);

  const adresse = (fiche ? adresseProuvee(fiche) : null) ?? undefined;

  return {
    kind: "person",
    username,
    ...(adresse === undefined ? {} : { email: adresse }),
    ...(Object.keys(handles).length > 0 ? { handles } : {}),
  };
}

/**
 * Les étapes que des profils ouvrent ensemble pour une personne, et les refus qui empêchent d'en
 * enregistrer aucune.
 *
 * Le catalogue interrogé est celui de tous les systèmes qui déclarent savoir donner,
 * et jamais celui des systèmes où la personne est observée : la source s'inverse d'un
 * sens à l'autre, puisqu'à l'arrivée elle n'a par définition encore aucun compte.
 */
export async function octroisDesProfils(
  profils: readonly Profil[],
  personId: string,
  username: string,
  maintenant: Date,
): Promise<OctroiCalcule> {
  const [catalogue, sujet] = await Promise.all([
    catalogueOctroyeur(),
    sujetDeLaPersonne(personId, username),
  ]);

  return assemblerOctrois(profils, catalogue, sujet, maintenant);
}
