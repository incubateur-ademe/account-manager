import { CONNECTEURS } from "@/connectors";
import { type EtapeAAcces, retraitCouvert } from "@/core/acces-modele";
import { accesRetireEcrit } from "@/core/acces-retire";
import { designe, type ObservedAccess, type PlannedStep, type SubjectRef } from "@/core/connector";
import type { RefusDOctroi } from "@/core/octroi";
import { autoriseUneRevocation } from "@/core/rapprochement";
import { sujetDeLaPersonne } from "@/lib/arrivee";
import { prisma } from "@/lib/db";

/** Vivant, ou lu par le calcul qu'on a confirmé. */
export function vivantOuLu(lus: readonly string[] | undefined) {
  return lus === undefined
    ? { vanishedAt: null }
    : { OR: [{ vanishedAt: null }, { id: { in: [...lus] } }] };
}

function retraitSansVoie(
  systeme: string,
  acces: ObservedAccess,
  ressource: string,
  sujet: SubjectRef & { kind: "person" },
): PlannedStep {
  const compte = acces.identityHandle ?? acces.identityExternalId ?? sujet.username;
  const titre = `Retirer ${sujet.username} de ${ressource}`;

  return {
    systemKey: systeme,
    capability: "revoke",
    tier: "manual",
    action: "retirer-un-acces",
    label: titre,
    params: { compte },
    riskLevel: "medium",
    expectedState: {},
    idempotencyKey: `${systeme}:${acces.resourceExternalId ?? ressource}:retrait:${sujet.username}:${acces.role}`,
    manual: {
      title: titre,
      runbook: `Retirez le compte ${compte} de ${ressource}. Son rôle y est « ${acces.role} ».`,
      doneWhen: `Le compte ${compte} n'a plus le rôle « ${acces.role} » sur ${ressource}.`,
    },
  };
}

function surLaMemeRessource<Acces extends { resource: { externalId: string } }>(
  acces: readonly Acces[],
  ressource: { externalId: string },
): Acces[] {
  return acces.filter(({ resource }) => resource.externalId === ressource.externalId);
}

interface AccesRetire {
  systeme: string;
  externalId: string;
  label: string;
  url: string | null;
}

export interface RetraitsDuModele {
  etapes: readonly PlannedStep[];
  lus: { identites: readonly string[]; acces: readonly string[] };
  vises: readonly AccesRetire[];
}

export const AUCUN_RETRAIT: RetraitsDuModele = {
  etapes: [],
  lus: { identites: [], acces: [] },
  vises: [],
};

/**
 * Les étapes qui retirent les accès choisis, et eux seuls.
 *
 * Un accès choisi qui a disparu, ou que le modèle ne couvre plus, ne produit aucune étape.
 * L'empreinte s'en trouve changée, et le plan confirmé ne part pas sans être repris.
 */
export async function retraitsDuModele(
  personId: string,
  username: string,
  choisis: readonly string[],
  etapes: readonly EtapeAAcces[],
  lus?: { identites: readonly string[]; acces: readonly string[] } | undefined,
): Promise<RetraitsDuModele> {
  if (choisis.length === 0) {
    return AUCUN_RETRAIT;
  }

  const [lignes, sujet] = await Promise.all([
    prisma.accessGrant.findMany({
      where: {
        AND: [{ id: { in: [...choisis] } }, vivantOuLu(lus?.acces)],
        externalIdentity: { personId, ...vivantOuLu(lus?.identites) },
      },
      select: {
        id: true,
        role: true,
        resource: { select: { externalId: true, label: true, url: true } },
        externalIdentity: {
          select: {
            id: true,
            provider: true,
            externalId: true,
            handle: true,
            matchMethod: true,
            grants: {
              // Les seuls lus d'abord : un rôle apparu depuis la confirmation changerait
              // l'empreinte, et bloquerait la suite du plan.
              where: lus ? { id: { in: [...lus.acces] } } : { vanishedAt: null },
              select: { id: true, role: true, resource: { select: { externalId: true } } },
            },
          },
        },
      },
      orderBy: { id: "asc" },
    }),
    sujetDeLaPersonne(personId, username),
  ]);

  const retenues = lignes.filter(
    ({ externalIdentity }) =>
      autoriseUneRevocation(externalIdentity.matchMethod) &&
      retraitCouvert(etapes, externalIdentity.provider),
  );

  return {
    etapes: retenues.flatMap(({ role, resource, externalIdentity }) => {
      const acces: ObservedAccess = {
        identityExternalId: externalIdentity.externalId,
        identityHandle: externalIdentity.handle,
        resourceExternalId: resource.externalId,
        resourceLabel: resource.label,
        role,
      };
      const connecteur = CONNECTEURS.find(
        ({ contract }) => contract.key === externalIdentity.provider,
      );
      const planifiees = connecteur?.planifierRetrait?.(acces, sujet) ?? [];

      const voulues =
        planifiees.length > 0
          ? planifiees
          : [
              retraitSansVoie(
                externalIdentity.provider,
                acces,
                resource.label,
                sujet as SubjectRef & { kind: "person" },
              ),
            ];

      const rolesGardes = surLaMemeRessource(externalIdentity.grants, resource)
        .map((autre) => autre.role)
        .filter((autre) => autre !== role);

      return voulues.map((etape) => ({
        ...etape,
        idempotencyKey: `${etape.idempotencyKey}:${externalIdentity.externalId}`,
        params: {
          ...etape.params,
          ...accesRetireEcrit({
            ressource: resource.externalId,
            compte: externalIdentity.externalId,
            role,
            gardes: rolesGardes,
          }),
        },
      }));
    }),
    lus: {
      identites: [...new Set(retenues.map(({ externalIdentity }) => externalIdentity.id))],
      acces: [
        ...new Set(
          retenues.flatMap(({ id, resource, externalIdentity }) => [
            id,
            ...surLaMemeRessource(externalIdentity.grants, resource).map((autre) => autre.id),
          ]),
        ),
      ],
    },
    vises: retenues.map(({ resource, externalIdentity }) => ({
      systeme: externalIdentity.provider,
      externalId: resource.externalId,
      label: resource.label,
      url: resource.url,
    })),
  };
}

/**
 * Les ouvertures d'un plan dont le même plan retire la ressource.
 *
 * Les deux étapes n'ont pas d'ordre garanti : l'accès ouvert serait coupé par l'autre, ou
 * l'ouverture se solderait sur l'accès qu'on s'apprête à couper.
 */
export function ouverturesRetirees(
  octrois: readonly PlannedStep[],
  vises: readonly AccesRetire[],
): RefusDOctroi[] {
  return octrois.flatMap((etape) => {
    const ouvert = CONNECTEURS.find(
      ({ contract }) => contract.key === etape.systemKey,
    )?.accesDeLOctroi?.(etape);
    // Un connecteur qui ne nomme pas la ressource ouverte ne permet pas d'écarter la collision.
    const retire = vises.find(
      (vise) =>
        vise.systeme === etape.systemKey &&
        (!ouvert ||
          designe(ouvert.ressource, vise) ||
          (ouvert.parent !== undefined && designe(ouvert.parent, vise))),
    );

    return retire
      ? [
          {
            profil: etape.label,
            etape: etape.label,
            acces: 0,
            systeme: etape.systemKey,
            motif: `le même plan retire l'accès à ${retire.label}. Gardez l'ouverture ou le retrait, pas les deux.`,
          },
        ]
      : [];
  });
}
