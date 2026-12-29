import { CONNECTEURS } from "@/connectors";
import {
  AUCUN_CHOIX,
  type ChoixDAcces,
  cleDAccesDeProfil,
  type EtapeAAcces,
  retraitCouvert,
} from "@/core/acces-modele";
import { designe, type SubjectRef } from "@/core/connector";
import { autoriseUneRevocation } from "@/core/rapprochement";
import { lireScopeSaisi, scopeEnTexte } from "@/core/scope-saisi";
import { NOMMAGE } from "@/lib/acces";
import { type ProfilsResolus, sujetDeLaPersonne } from "@/lib/arrivee";
import { prisma } from "@/lib/db";
import { etapesDeclarees } from "@/lib/modele-plan";

import { systemesOfferts } from "./systemes";

export interface ScopeAChoisir {
  etape: string;
  titre: string;
  systeme: string;
  formes: readonly string[];
}

export interface AccesDeProfilPropose {
  cle: string;
  profil: string;
  systeme: string;
  scope: string;
  dejaPresent: boolean;
}

export interface RetraitPropose {
  id: string;
  systeme: string;
  ressource: string;
  role: string;
  compte: string;
  /** Rattaché à la startup quittée. */
  rattache: boolean;
}

export interface Propositions {
  scopes: readonly ScopeAChoisir[];
  accesDeProfil: readonly AccesDeProfilPropose[];
  retraits: readonly RetraitPropose[];
}

export interface DemandeDeModele {
  templateId: string;
  quittee: string | null;
  rejointe: string | null;
}

interface PropositionsLues extends Propositions {
  etapes: readonly EtapeAAcces[];
  /** Les accès de profil tels qu'ils se gardent une fois cochés, par clé. */
  accesParCle: ReadonlyMap<string, ChoixDAcces["acces"][number]>;
}

async function accesVivantsSurs(personId: string) {
  const lus = await prisma.accessGrant.findMany({
    where: { vanishedAt: null, externalIdentity: { personId, vanishedAt: null } },
    select: {
      id: true,
      role: true,
      resource: { select: { id: true, parentId: true, externalId: true, label: true, url: true } },
      externalIdentity: {
        select: { provider: true, externalId: true, handle: true, matchMethod: true },
      },
    },
    orderBy: { id: "asc" },
  });
  return lus.filter(({ externalIdentity }) => autoriseUneRevocation(externalIdentity.matchMethod));
}

type AccesVivant = Awaited<ReturnType<typeof accesVivantsSurs>>[number];

function estPresent(
  systeme: string,
  scope: unknown,
  sujet: SubjectRef,
  vivants: readonly AccesVivant[],
): boolean {
  const surLeSysteme = vivants.filter(
    ({ externalIdentity }) => externalIdentity.provider === systeme,
  );
  const connecteur = CONNECTEURS.find(({ contract }) => contract.key === systeme);
  if (surLeSysteme.length === 0 || connecteur === undefined) {
    return false;
  }
  if (connecteur.accesDeLOctroi === undefined) {
    return true;
  }
  if (!connecteur.contract.scopeSchema.safeParse(scope).success) {
    return false;
  }

  const vises = (connecteur.planifierOctroi?.(scope, sujet) ?? []).map((etape) =>
    connecteur.accesDeLOctroi?.(etape),
  );
  return (
    vises.length > 0 &&
    vises.every(
      (vise) =>
        vise !== undefined &&
        surLeSysteme.some(
          ({ role, resource }) => vise.roles.includes(role) && designe(vise.ressource, resource),
        ),
    )
  );
}

/** Ce qu'un modèle libre laisse choisir pour une personne, avant l'ouverture du dossier. */
export async function propositionsDuModele(
  personne: { id: string; username: string },
  demande: DemandeDeModele,
  profils: ProfilsResolus,
  maintenant: Date,
): Promise<PropositionsLues> {
  const [{ acces: etapes }, vivants, sujet, rattachements] = await Promise.all([
    etapesDeclarees(personne.id, "CUSTOM", maintenant, profils.cles, {
      ...demande,
      choix: AUCUN_CHOIX,
    }),
    accesVivantsSurs(personne.id),
    sujetDeLaPersonne(personne.id, personne.username),
    demande.quittee === null
      ? []
      : prisma.resourceAssignment.findMany({
          where: { startupGhid: demande.quittee, endedAt: null },
          select: { resourceId: true },
        }),
  ]);

  const systemes = new Map(systemesOfferts().map((systeme) => [systeme.cle, systeme]));
  const quittees = new Set(rattachements.map(({ resourceId }) => resourceId));
  const accesParCle = new Map<string, ChoixDAcces["acces"][number]>();

  const accesDeProfil = profils.profils.flatMap((profil) =>
    profil.accesses.map(({ system, scope }) => {
      const cle = cleDAccesDeProfil(profil.key, system, scope);
      const garde = scope as Record<string, unknown>;
      accesParCle.set(cle, { profil: profil.key, systeme: system, scope: garde });
      return {
        cle,
        profil: profil.label,
        systeme: NOMMAGE.systeme(system),
        scope: scopeEnTexte(garde),
        dejaPresent: estPresent(system, scope, sujet, vivants),
      };
    }),
  );

  const retraits = vivants
    .filter(({ externalIdentity }) => retraitCouvert(etapes, externalIdentity.provider))
    .map(({ id, role, resource, externalIdentity }) => ({
      id,
      systeme: NOMMAGE.systeme(externalIdentity.provider),
      ressource: resource.label,
      role: NOMMAGE.role(externalIdentity.provider, role),
      compte: externalIdentity.handle ?? externalIdentity.externalId,
      rattache:
        quittees.has(resource.id) ||
        (resource.parentId !== null && quittees.has(resource.parentId)),
    }))
    .sort((a, b) =>
      `${a.systeme} ${a.ressource}`.localeCompare(`${b.systeme} ${b.ressource}`, "fr"),
    );

  return {
    etapes,
    accesParCle,
    scopes: etapes.flatMap(({ cle, titre, acces }) =>
      acces.sens === "ENTRY" && acces.scope === null
        ? [
            {
              etape: cle,
              titre,
              systeme: NOMMAGE.systeme(acces.systeme),
              formes: systemes.get(acces.systeme)?.formesDeScope ?? [],
            },
          ]
        : [],
    ),
    accesDeProfil,
    retraits,
  };
}

export function aChoisir({ scopes, accesDeProfil, retraits }: Propositions): boolean {
  return scopes.length + accesDeProfil.length + retraits.length > 0;
}

export const CHOIX_PERIMES =
  "Un des accès choisis n'est plus proposé. Rechargez la page, puis refaites vos choix.";

/** Le nom du champ où se saisit le scope d'une étape. */
export function champDuScope(etape: string): string {
  return `scope:${etape}`;
}

/** Relit les choix envoyés. N'en garde que ce qui figure parmi les propositions du moment. */
export function lireLesChoix(
  formData: FormData,
  propositions: PropositionsLues,
): { choix: ChoixDAcces } | { erreur: string } {
  const acces: ChoixDAcces["acces"] = [];
  for (const cle of new Set(formData.getAll("acces").map(String))) {
    const propose = propositions.accesParCle.get(cle);
    if (propose === undefined) {
      return { erreur: CHOIX_PERIMES };
    }
    acces.push(propose);
  }

  const offerts = new Set(propositions.retraits.map(({ id }) => id));
  const retraits = [...new Set(formData.getAll("retrait").map(String))].sort();
  if (retraits.some((id) => !offerts.has(id))) {
    return { erreur: CHOIX_PERIMES };
  }

  const scopes: ChoixDAcces["scopes"] = [];
  for (const { etape, titre } of propositions.scopes) {
    const saisi = formData.get(champDuScope(etape));
    if (saisi === null) {
      return { erreur: CHOIX_PERIMES };
    }
    const scope = lireScopeSaisi(String(saisi));
    if (scope === null) {
      return {
        erreur: `La saisie de l'étape « ${titre} » ne se lit pas. Écrivez une clé et sa valeur par ligne, sous la forme « clé: valeur ».`,
      };
    }
    scopes.push({ etape, scope });
  }

  return { choix: { acces, scopes, retraits } };
}
