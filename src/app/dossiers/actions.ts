"use server";

import { redirect } from "next/navigation";

import { catalogueDOctroi } from "@/connectors";
import { jourSaisi } from "@/core/derogation";
import type { SensDossier } from "@/core/dossier";
import { REFUS_DATE_D_ARRIVEE } from "@/core/libelle-dossier";
import { verifierProfils } from "@/core/octroi";
import { echeanceEffective } from "@/core/rattachement-startup";
import { actionTracee } from "@/lib/actions";
import { profilsAAppliquer, profilsDeLaPolitique, REFUS_POLITIQUE_ILLISIBLE } from "@/lib/arrivee";
import { prisma } from "@/lib/db";
import {
  calculerPlan,
  enregistrerPlanDOuverture,
  messageDeRefus,
  ouvrirDossier,
  profilsDesDernieresArrivees,
} from "@/lib/dossier";
import { requireOperateur } from "@/lib/session";

export interface EtatDossier {
  erreur?: string;
}

/**
 * Ouvre un dossier et calcule son plan. Rien n'est exécuté et rien n'est confirmé :
 * à ce stade, l'outil dit ce qu'il faudrait faire, et c'est tout.
 */
async function ouvrir(sens: SensDossier, formData: FormData): Promise<EtatDossier> {
  await requireOperateur();

  const username = String(formData.get("username") ?? "").trim();
  if (!username) {
    return { erreur: "Aucune personne n'a été choisie. Rechargez la page." };
  }

  const coches = formData.getAll("profil").map((cle) => String(cle).trim());
  const profils = profilsAAppliquer(sens, coches.filter(Boolean));
  if (profils === null) {
    return { erreur: REFUS_POLITIQUE_ILLISIBLE };
  }

  // La seconde passe de la validation d'une politique, ici et pas au chargement : elle
  // refuse ces profils sans faire tomber le reste, là où `policy()` qui lèverait
  // arrêterait net la collecte nocturne de tout le parc. Elle précède l'ouverture, pour
  // que le refus arrive sous le formulaire plutôt qu'au milieu d'une écriture.
  const refusDeProfil =
    sens === "ONBOARDING" ? verifierProfils(profils.profils, catalogueDOctroi()) : [];
  if (refusDeProfil.length > 0) {
    return { erreur: messageDeRefus(refusDeProfil) };
  }

  const dateSaisie = sens === "ONBOARDING" ? String(formData.get("date") ?? "").trim() : "";
  const dateDArrivee = jourSaisi(dateSaisie);
  if (dateSaisie && !dateDArrivee) {
    return { erreur: REFUS_DATE_D_ARRIVEE };
  }

  const personne = await prisma.person.findUnique({
    where: { username },
    select: {
      id: true,
      username: true,
      missionEnd: true,
      startupAssignments: {
        where: { endedAt: null },
        select: { startupGhid: true, until: true, endedAt: true },
      },
    },
  });

  if (!personne) {
    return { erreur: "Cette personne n'existe plus." };
  }

  // Un départ reprend les étapes d'un profil que la politique a retiré depuis, à la
  // condition que l'arrivée l'ait porté. Tout autre inconnu vient d'un formulaire périmé.
  const anciens =
    sens === "OFFBOARDING" && profils.inconnus.length > 0
      ? ((await profilsDesDernieresArrivees([personne.id])).get(personne.id) ?? [])
      : [];
  const inconnu = profils.inconnus.find((cle) => !anciens.includes(cle));
  if (inconnu !== undefined) {
    return {
      erreur: `Le profil « ${inconnu} » n'existe pas dans la politique. Choisissez-en un dans la liste, ou déclarez-le sous profiles.`,
    };
  }

  const maintenant = new Date();

  // La date de départ de quelqu'un dont l'accès est prolongé est la date prolongée,
  // sans quoi le dossier contredirait sa fiche. Rien en base ne dit quand quelqu'un
  // commence, la date d'une arrivée est donc celle de l'opérateur.
  const echeance =
    sens === "OFFBOARDING"
      ? echeanceEffective(personne.missionEnd, personne.startupAssignments, maintenant)
      : dateDArrivee;

  let dejaOuvert = false;
  const dossierId = await actionTracee({
    action: "dossier.ouverture",
    targetType: "personne",
    targetId: personne.username,
    after: {
      sens,
      echeance: echeance?.toISOString().slice(0, 10) ?? null,
      profils: profils.cles,
    },
    revalider: [`/personnes/${personne.username}`],
    ecrire: async (operateur) => {
      const dossier = await ouvrirDossier(personne.id, sens, echeance, profils.cles);
      if (dossier.deja) {
        dejaOuvert = true;

        // Un dossier vivant sans plan est le reste d'une ouverture interrompue entre ses
        // deux écritures. Sans cette reprise il n'a plus que l'annulation pour issue, le
        // recalcul exigeant un brouillon qui n'existe pas.
        if ((await prisma.plan.count({ where: { accessCaseId: dossier.id } })) > 0) {
          return dossier.id;
        }
      }

      const calcule = await calculerPlan(
        sens,
        personne.id,
        personne.username,
        maintenant,
        profilsDeLaPolitique(dossier.profileKeys),
      );

      // La construction échoue et rien ne s'enregistre : un profil dont un accès ne
      // s'applique pas n'ouvre pas les autres à moitié.
      if (calcule.refus.length > 0) {
        throw new Error(messageDeRefus(calcule.refus));
      }

      await enregistrerPlanDOuverture(
        { kind: sens, accessCaseId: dossier.id },
        calcule,
        operateur.username,
        maintenant,
      );
      return dossier.id;
    },
  });

  // Hors du passage tracé : `redirect` interrompt le flux par une exception que le
  // journal prendrait pour un échec, et l'action serait consignée comme ratée alors
  // qu'elle a abouti. Le drapeau dit au dossier s'il vient d'être ouvert ou s'il
  // attendait déjà : sans lui, un second clic donne l'impression d'en avoir créé un
  // deuxième.
  redirect(`/dossiers/${dossierId}${dejaOuvert ? "?deja=1" : ""}`);
}

export async function ouvrirDepart(
  _etat: EtatDossier | null,
  formData: FormData,
): Promise<EtatDossier> {
  return ouvrir("OFFBOARDING", formData);
}

export async function ouvrirArrivee(
  _etat: EtatDossier | null,
  formData: FormData,
): Promise<EtatDossier> {
  return ouvrir("ONBOARDING", formData);
}
