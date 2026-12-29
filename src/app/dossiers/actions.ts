"use server";

import { redirect } from "next/navigation";

import {
  aChoisir,
  type DemandeDeModele,
  lireLesChoix,
  propositionsDuModele,
} from "@/app/modeles/propositions";
import { catalogueDOctroi } from "@/connectors";
import { AUCUN_CHOIX } from "@/core/acces-modele";
import { jourSaisi } from "@/core/derogation";
import type { SensDossier } from "@/core/dossier";
import { ETATS_VIVANTS } from "@/core/dossier";
import { REFUS_DATE_D_ARRIVEE } from "@/core/libelle-dossier";
import { CLE_INCUBATEUR } from "@/core/modele-plan";
import { verifierProfils } from "@/core/octroi";
import { echeanceEffective } from "@/core/rattachement-startup";
import { Prisma } from "@/generated/prisma/client";
import { actionTracee } from "@/lib/actions";
import { profilsAAppliquer, profilsDeLaPolitique, REFUS_POLITIQUE_ILLISIBLE } from "@/lib/arrivee";
import { prisma } from "@/lib/db";
import {
  calculerPlan,
  enregistrerPlanDOuverture,
  messageDeRefus,
  ouvrirDossier,
  ouvrirDossierLibre,
  profilsDesDernieresArrivees,
} from "@/lib/dossier";
import { departOuvertSur, REFUS_MODELE_PENDANT_UN_DEPART } from "@/lib/geste";
import { requireOperateur } from "@/lib/session";

export interface EtatDossier {
  erreur?: string;
}

const PERSONNE_NON_CHOISIE = "Aucune personne n'a été choisie. Rechargez la page.";
const PERSONNE_DISPARUE = "Cette personne n'existe plus.";
const MODELE_DISPARU = "Ce modèle a été supprimé. Rechargez la page, puis choisissez-en un autre.";

/** Le modèle supprimé entre sa lecture et l'ouverture du dossier qui le référence. */
function modeleDisparu(erreur: unknown): boolean {
  return erreur instanceof Prisma.PrismaClientKnownRequestError && erreur.code === "P2003";
}

function refusDeProfilInconnu(cle: string): string {
  return `Le profil « ${cle} » n'existe pas dans la politique. Choisissez-en un dans la liste, ou déclarez-le sous profiles.`;
}

function versLeDossier(dossierId: string, dejaOuvert: boolean): never {
  redirect(`/dossiers/${dossierId}${dejaOuvert ? "?deja=1" : ""}`);
}

function versLeChoixDesAcces(
  username: string,
  { templateId, quittee, rejointe }: DemandeDeModele,
  profils: readonly string[],
): never {
  const recherche = new URLSearchParams({ modele: templateId });
  if (quittee !== null) {
    recherche.set("quittee", quittee);
  }
  if (rejointe !== null) {
    recherche.set("rejointe", rejointe);
  }
  for (const cle of profils) {
    recherche.append("profil", cle);
  }
  redirect(`/personnes/${username}/modele?${recherche}`);
}

/**
 * Ouvre un dossier et calcule son plan. Rien n'est exécuté et rien n'est confirmé :
 * à ce stade, l'outil dit ce qu'il faudrait faire, et c'est tout.
 */
async function ouvrir(sens: SensDossier, formData: FormData): Promise<EtatDossier> {
  await requireOperateur();

  const username = String(formData.get("username") ?? "").trim();
  if (!username) {
    return { erreur: PERSONNE_NON_CHOISIE };
  }

  const coches = formData.getAll("profil").map(String);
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

  // Une arrivée seulement : un départ coupe aussi ce que les connecteurs ont constaté,
  // et le refuser laisserait ces accès ouverts.
  if (sens === "ONBOARDING" && !(await arriveePossible(username))) {
    return {
      erreur:
        "Le modèle d'arrivée de l'incubateur ne contient aucune étape. Ajoutez-en une depuis la page Modèles, puis ouvrez cette arrivée.",
    };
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
    return { erreur: PERSONNE_DISPARUE };
  }

  // Un départ reprend les étapes d'un profil que la politique a retiré depuis, à la
  // condition que l'arrivée l'ait porté. Tout autre inconnu vient d'un formulaire périmé.
  const anciens =
    sens === "OFFBOARDING" && profils.inconnus.length > 0
      ? ((await profilsDesDernieresArrivees([personne.id])).get(personne.id) ?? [])
      : [];
  const inconnu = profils.inconnus.find((cle) => !anciens.includes(cle));
  if (inconnu !== undefined) {
    return { erreur: refusDeProfilInconnu(inconnu) };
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
  versLeDossier(dossierId, dejaOuvert);
}

/** Une arrivée déjà ouverte se rejoint toujours, même si son modèle s'est vidé depuis. */
async function arriveePossible(username: string): Promise<boolean> {
  const etapes = await prisma.planTemplateStep.count({
    where: { template: { ownerKey: CLE_INCUBATEUR, kind: "ONBOARDING" } },
  });
  if (etapes > 0) {
    return true;
  }
  const ouvertes = await prisma.accessCase.count({
    where: {
      person: { username },
      kind: "ONBOARDING",
      state: { in: [...ETATS_VIVANTS] },
      plans: { some: {} },
    },
  });
  return ouvertes > 0;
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

/**
 * Applique un modèle libre à une personne : un dossier de plus, avec son propre plan,
 * qui n'ouvre ni une arrivée ni un départ.
 */
export async function appliquerModele(
  _etat: EtatDossier | null,
  formData: FormData,
): Promise<EtatDossier> {
  await requireOperateur();

  const lire = (champ: string) => String(formData.get(champ) ?? "").trim();
  const username = lire("username");
  if (!username) {
    return { erreur: PERSONNE_NON_CHOISIE };
  }

  const templateId = lire("modele");
  if (!templateId) {
    return { erreur: "Choisissez le modèle à appliquer." };
  }

  const quittee = lire("quittee") || null;
  const rejointe = lire("rejointe") || null;
  if (quittee !== null && quittee === rejointe) {
    return { erreur: "Choisissez deux startups différentes, ou une seule des deux." };
  }

  const profils = profilsAAppliquer(
    "CUSTOM",
    formData.getAll("profil").map(String).filter(Boolean),
  );
  if (profils === null) {
    return { erreur: REFUS_POLITIQUE_ILLISIBLE };
  }
  const inconnu = profils.inconnus[0];
  if (inconnu !== undefined) {
    return { erreur: refusDeProfilInconnu(inconnu) };
  }

  const ghids = [quittee, rejointe].filter((ghid) => ghid !== null);
  const [personne, modele, startups] = await Promise.all([
    prisma.person.findUnique({ where: { username }, select: { id: true, username: true } }),
    prisma.planTemplate.findFirst({
      where: { id: templateId, kind: "CUSTOM", extendsId: null },
      select: { id: true, label: true, _count: { select: { steps: true } } },
    }),
    ghids.length > 0 ? prisma.startup.count({ where: { ghid: { in: ghids } } }) : 0,
  ]);

  if (!personne) {
    return { erreur: PERSONNE_DISPARUE };
  }
  if (!modele?.label) {
    return { erreur: MODELE_DISPARU };
  }
  if (modele._count.steps === 0) {
    return {
      erreur: `Le modèle « ${modele.label} » ne contient aucune étape. Ajoutez-en une avant de l'appliquer.`,
    };
  }
  if (startups < ghids.length) {
    return { erreur: "Une des startups choisies n'existe plus. Rechargez la page." };
  }
  if (await departOuvertSur(personne.id)) {
    return { erreur: REFUS_MODELE_PENDANT_UN_DEPART };
  }

  const maintenant = new Date();
  const demande = { templateId: modele.id, quittee, rejointe };
  const dejaVivant = await prisma.accessCase.count({
    where: {
      personId: personne.id,
      kind: "CUSTOM",
      templateId: modele.id,
      state: { in: [...ETATS_VIVANTS] },
    },
  });

  const choisi = lire("choisi") !== "";
  const choixPerdus = `Un dossier « ${modele.label} » est déjà ouvert pour cette personne, et vos choix n'ont pas été enregistrés. Ouvrez-le depuis sa fiche.`;
  if (dejaVivant > 0 && choisi) {
    return { erreur: choixPerdus };
  }

  let choix = AUCUN_CHOIX;
  if (dejaVivant === 0) {
    const propositions = await propositionsDuModele(personne, demande, profils, maintenant);
    if (!choisi && aChoisir(propositions)) {
      versLeChoixDesAcces(personne.username, demande, profils.cles);
    }

    const lus = lireLesChoix(formData, propositions);
    if ("erreur" in lus) {
      return lus;
    }
    choix = lus.choix;

    const { refus } = await calculerPlan(
      "CUSTOM",
      personne.id,
      personne.username,
      maintenant,
      profils,
      undefined,
      undefined,
      { ...demande, choix },
    );
    if (refus.length > 0) {
      return { erreur: messageDeRefus(refus) };
    }
  }

  const applique = { ...demande, nom: modele.label, choix };

  let dejaOuvert = false;
  const ouverture = actionTracee({
    action: "dossier.ouverture",
    targetType: "personne",
    targetId: personne.username,
    after: {
      sens: "CUSTOM",
      modele: modele.label,
      quittee,
      rejointe,
      profils: profils.cles,
      choix,
    },
    revalider: [`/personnes/${personne.username}`],
    ecrire: async (operateur) => {
      const dossier = await ouvrirDossierLibre(personne.id, applique, profils.cles);
      if (dossier.deja) {
        dejaOuvert = true;
        if ((await prisma.plan.count({ where: { accessCaseId: dossier.id } })) > 0) {
          return dossier.id;
        }
      }

      // Sur ce que le dossier garde, et non sur la saisie : un dossier déjà ouvert a pu
      // être rempli avec d'autres startups et d'autres profils.
      const calcule = await calculerPlan(
        "CUSTOM",
        personne.id,
        personne.username,
        maintenant,
        profilsDeLaPolitique(dossier.profileKeys),
        undefined,
        undefined,
        dossier.modele,
      );
      if (calcule.refus.length > 0) {
        throw new Error(messageDeRefus(calcule.refus));
      }

      await enregistrerPlanDOuverture(
        { kind: "CUSTOM", accessCaseId: dossier.id },
        calcule,
        operateur.username,
        maintenant,
      );
      return dossier.id;
    },
  });

  let dossierId: string;
  try {
    dossierId = await ouverture;
  } catch (erreur) {
    if (modeleDisparu(erreur)) {
      return { erreur: MODELE_DISPARU };
    }
    throw erreur;
  }

  // Deux envois simultanés passent tous les deux la première lecture. Le second retrouve
  // le dossier du premier, rempli avec d'autres choix que les siens.
  if (dejaOuvert && choisi) {
    return { erreur: choixPerdus };
  }

  versLeDossier(dossierId, dejaOuvert);
}
