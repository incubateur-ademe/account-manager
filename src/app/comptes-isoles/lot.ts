"use server";

import { randomUUID } from "node:crypto";

import { unstable_rethrow } from "next/navigation";

import { connecteur } from "@/connectors";
import { propositionDeMachine, REVUE_PAR_DEFAUT } from "@/core/compte-de-service";
import { NOMMAGE } from "@/lib/acces";
import {
  declarerPourCompte,
  type IdentiteIsolee,
  identiteATraiter,
  type Refus,
  rattacherAuDetenteur,
} from "@/lib/compte-isole";
import { prisma } from "@/lib/db";
import { requireOperateur } from "@/lib/session";

import { LOT_ISOLES } from "./redaction-lot";

export interface ResumeDuLotDeComptes {
  total: number;
  traites: number;
  echecs: { id: string; nom: string; detail: string }[];
  lot: string;
}

export type EtatLotDeComptes =
  | { erreur: string; confirmationRequise?: true }
  | ResumeDuLotDeComptes
  | null;

function lireSelection(formData: FormData): string[] {
  return [
    ...new Set(
      formData
        .getAll("id")
        .map((valeur) => String(valeur).trim())
        .filter((valeur) => valeur.length > 0),
    ),
  ];
}

/**
 * Un échec reste borné à son compte, et les comptes se traitent l'un après l'autre :
 * le contrôle d'une fiche déjà porteuse d'un compte doit voir celui que la ligne
 * précédente vient d'y rattacher.
 */
async function traiterChacun(
  ids: readonly string[],
  traiter: (identite: IdentiteIsolee, lot: string) => Promise<Refus>,
): Promise<ResumeDuLotDeComptes> {
  const lot = randomUUID();
  let traites = 0;
  const echecs: ResumeDuLotDeComptes["echecs"] = [];

  for (const id of ids) {
    let nom: string = LOT_ISOLES.compteSansNom;
    try {
      const identite = await identiteATraiter(id);
      if ("erreur" in identite) {
        const connue = await prisma.externalIdentity.findUnique({
          where: { id },
          select: { provider: true, handle: true },
        });
        echecs.push({ id, nom: connue ? nommer(connue) : nom, detail: identite.erreur });
        continue;
      }

      nom = nommer(identite);
      const refus = await traiter(identite, lot);
      if (refus) {
        echecs.push({ id, nom, detail: refus.erreur });
      } else {
        traites += 1;
      }
    } catch (error: unknown) {
      unstable_rethrow(error);
      // Une erreur de la base nommerait à l'écran son modèle et sa contrainte.
      console.error("[lot] échec d'une écriture", id, error);
      echecs.push({ id, nom, detail: LOT_ISOLES.echecTechnique });
    }
  }

  return { total: ids.length, traites, echecs, lot };
}

const nommer = ({ provider, handle }: { provider: string; handle: string }) =>
  `${NOMMAGE.systeme(provider)}, ${handle}`;

const SELECTION_PERSONNE = { id: true, username: true, source: true, betaUuid: true } as const;

/** Une fiche que seuls ses comptes font exister : lui en ajouter un affirme une identité. */
const sansPivot = (personne: { source: string; betaUuid: string | null }) =>
  personne.source === "LOCAL" && personne.betaUuid === null;

/**
 * La personne vient de l'écran, compte par compte, et non d'un nouveau calcul : une
 * fiche apparue entre-temps ferait rattacher à quelqu'un que l'opérateur n'a pas lu.
 */
export async function confirmerPropositionsEnLot(
  _etat: EtatLotDeComptes,
  formData: FormData,
): Promise<EtatLotDeComptes> {
  await requireOperateur();

  const ids = lireSelection(formData);
  if (ids.length === 0) {
    return { erreur: LOT_ISOLES.selectionVide };
  }

  return traiterChacun(ids, async (identite, lot) => {
    const personneId = String(formData.get(`cible-${identite.id}`) ?? "").trim();
    const personne = personneId
      ? await prisma.person.findUnique({ where: { id: personneId }, select: SELECTION_PERSONNE })
      : null;
    if (!personne) {
      return { erreur: LOT_ISOLES.sansPersonne };
    }

    return rattacherAuDetenteur(
      identite,
      {
        cible: personne.username,
        vers: { personId: personne.id },
        ...(sansPivot(personne) && {
          refusSiDejaPorteuse: LOT_ISOLES.memePersonneSeul(personne.username),
        }),
      },
      lot,
    );
  });
}

export async function rattacherEnLot(
  _etat: EtatLotDeComptes,
  formData: FormData,
): Promise<EtatLotDeComptes> {
  await requireOperateur();

  const ids = lireSelection(formData);
  if (ids.length === 0) {
    return { erreur: LOT_ISOLES.selectionVide };
  }
  const cible = String(formData.get("cible") ?? "").trim();
  if (!cible) {
    return { erreur: LOT_ISOLES.detenteurVide };
  }

  const [personne, compte] = await Promise.all([
    prisma.person.findUnique({ where: { username: cible }, select: SELECTION_PERSONNE }),
    prisma.serviceAccount.findUnique({
      where: { key: cible },
      select: { id: true, provider: true },
    }),
  ]);

  if (personne) {
    const aConfirmer = sansPivot(personne) && String(formData.get("confirme") ?? "") !== "oui";
    if (aConfirmer) {
      const autres = await prisma.externalIdentity.count({
        where: { personId: personne.id, vanishedAt: null, id: { notIn: ids } },
      });
      if (autres + ids.length > 1) {
        return { erreur: LOT_ISOLES.memePersonne(cible), confirmationRequise: true };
      }
    }
    return traiterChacun(ids, (identite, lot) =>
      rattacherAuDetenteur(
        identite,
        {
          cible,
          vers: { personId: personne.id },
          ...(aConfirmer && { refusSiDejaPorteuse: LOT_ISOLES.memePersonneSeul(cible) }),
        },
        lot,
      ),
    );
  }

  if (compte) {
    return traiterChacun(ids, async (identite, lot) =>
      compte.provider === identite.provider
        ? rattacherAuDetenteur(identite, { cible, vers: { serviceAccountId: compte.id } }, lot)
        : { erreur: LOT_ISOLES.autreSysteme(cible, NOMMAGE.systeme(compte.provider)) },
    );
  }

  return { erreur: LOT_ISOLES.detenteurInconnu(cible) };
}

export async function declarerMachinesEnLot(
  _etat: EtatLotDeComptes,
  formData: FormData,
): Promise<EtatLotDeComptes> {
  const operateur = await requireOperateur();

  const ids = lireSelection(formData);
  if (ids.length === 0) {
    return { erreur: LOT_ISOLES.selectionVide };
  }

  const purpose = String(formData.get("purpose") ?? "").trim();
  const ownerUsername = String(formData.get("ownerUsername") ?? "").trim();
  if (!purpose || !ownerUsername) {
    return { erreur: LOT_ISOLES.declarationIncomplete };
  }
  const reviewEveryDays = Number(formData.get("reviewEveryDays") ?? REVUE_PAR_DEFAUT);

  return traiterChacun(ids, async (identite, lot) => {
    const contrat = connecteur(identite.provider)?.contract;
    if (!contrat) {
      return { erreur: LOT_ISOLES.sansConnecteur };
    }
    const { key, label } = propositionDeMachine(contrat, identite, operateur.username);
    return declarerPourCompte(
      identite,
      { key, label, purpose, ownerUsername, reviewEveryDays },
      lot,
    );
  });
}
