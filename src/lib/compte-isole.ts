import { systemesQuiAccueillentUnCompteMachine } from "@/connectors";
import { lireDeclaration } from "@/core/compte-de-service";
import { Prisma } from "@/generated/prisma/client";
import { actionTracee } from "@/lib/actions";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import type { Utilisateur } from "@/lib/session";

export interface IdentiteIsolee {
  id: string;
  provider: string;
  handle: string;
  externalId: string;
}

/**
 * L'état dans lequel `identiteATraiter` a laissé passer le compte, redit en clause de
 * mise à jour. Il y est relu au moment d'écrire, et non tenu pour acquis depuis la
 * lecture : deux opérateurs qui traitent la même ligne en même temps liraient tous deux
 * un compte libre, et le second écraserait la décision du premier sans que rien ne le
 * dise. Écrire sous condition fait échouer le second, et l'échec annule sa transaction.
 */
export const ENCORE_A_TRANCHER: Prisma.ExternalIdentityWhereInput = {
  serviceAccountId: null,
  OR: [{ personId: null }, { matchMethod: "HEURISTIC" }],
};

/**
 * Le compte traité entre-temps. Rendue plutôt que laissée remonter : la transaction doit
 * échouer, mais une panne et une course ne se racontent pas pareil à qui traite.
 */
export class CompteDejaTranche extends Error {}

class FicheDejaPorteuse extends Error {}

const TRAITE_AILLEURS =
  "Ce compte vient d'être traité ailleurs. Rouvrez la file pour voir où il en est.";

/** Le refus d'une clé prise nomme le geste qui reste : sans lui, il se lit comme une impasse. */
const cleDejaPrise = (cle: string) =>
  `Un compte de service porte déjà la clé « ${cle} ». Rattachez-lui ce compte.`;

/**
 * Les trois refus que partagent les deux gestes de cet écran : le compte a disparu, il
 * est déjà tenu pour une machine, ou quelqu'un l'a déjà rattaché. Un rattachement issu
 * d'une ressemblance ne compte pas : c'est la supposition que cet écran demande de
 * trancher, et la refuser rendrait ces lignes intraitables.
 */
export async function identiteATraiter(id: string): Promise<IdentiteIsolee | { erreur: string }> {
  if (!id) {
    return { erreur: "Aucun compte n'a été choisi. Rechargez la page." };
  }

  const identite = await prisma.externalIdentity.findUnique({
    where: { id },
    select: {
      id: true,
      provider: true,
      handle: true,
      externalId: true,
      personId: true,
      serviceAccountId: true,
      matchMethod: true,
    },
  });

  if (!identite) {
    return { erreur: "Ce compte n'existe plus." };
  }
  if (identite.serviceAccountId !== null) {
    return { erreur: "Ce compte est déclaré comme compte de service." };
  }
  if (identite.personId !== null && identite.matchMethod !== "HEURISTIC") {
    return { erreur: "Ce compte est déjà rattaché." };
  }

  return {
    id: identite.id,
    provider: identite.provider,
    handle: identite.handle,
    externalId: identite.externalId,
  };
}

/**
 * Le constat disait que ce compte n'avait pas de détenteur connu ; il en a un désormais.
 * Attendre la collecte suivante pour le refermer laisserait afficher un problème déjà
 * résolu, et rien n'use plus vite une file que d'y retrouver ce qu'on vient de traiter.
 *
 * Sans marque de clôture humaine : la situation a cessé, elle n'a pas été jugée.
 */
export async function fermerLesConstatsResolus(
  tx: Prisma.TransactionClient,
  identiteId: string,
  raison: string,
  operateur: Utilisateur,
  lot?: string,
): Promise<void> {
  const resolus = await tx.finding.findMany({
    where: { externalIdentityId: identiteId, kind: "UNREGISTERED", closedAt: null },
    select: { id: true, dedupKey: true },
  });

  if (resolus.length === 0) {
    return;
  }

  await tx.finding.updateMany({
    where: { id: { in: resolus.map((constat) => constat.id) } },
    data: { closedAt: new Date(), closeReason: raison },
  });

  for (const constat of resolus) {
    audit({
      actorKind: "HUMAN",
      actorUsername: operateur.username,
      action: "finding.close",
      targetType: "finding",
      targetId: constat.dedupKey,
      ...(lot ? { correlationId: lot } : {}),
      after: { raison, voie: operateur.voie, ...(lot ? { lot } : {}) },
      result: "SUCCESS",
    });
  }
}

export type Refus = { erreur: string } | null;

export interface SaisieDeDeclaration {
  key: string;
  label: string;
  purpose: string;
  ownerUsername: string;
  reviewEveryDays: number;
}

/** Un `lot` rend toutes les écritures d'un même envoi au filtre d'exécution du journal. */
export async function declarerPourCompte(
  identite: IdentiteIsolee,
  saisie: SaisieDeDeclaration,
  lot?: string,
): Promise<Refus> {
  // Le système ne se saisit pas ici, il se constate : ce compte a été relevé sur un
  // système, et l'écran n'offre pas d'en choisir un autre. Lu du compte plutôt que du
  // formulaire, un champ posté à la main ne peut pas le contredire.
  const lecture = lireDeclaration(
    { ...saisie, provider: identite.provider },
    systemesQuiAccueillentUnCompteMachine().map(({ key }) => key),
    new Date(),
  );
  if ("erreur" in lecture) {
    return lecture;
  }
  const { declaration } = lecture;

  const existant = await prisma.serviceAccount.findUnique({
    where: { key: declaration.key },
    select: { key: true },
  });
  if (existant) {
    return { erreur: cleDejaPrise(declaration.key) };
  }

  try {
    await actionTracee({
      action: "compte-de-service.declaration",
      targetType: "compte-de-service",
      targetId: declaration.key,
      ...(lot ? { correlationId: lot } : {}),
      after: {
        ...declaration,
        compte: `${identite.provider}:${identite.handle}`,
        ...(lot ? { lot } : {}),
      },
      revalider: ["/comptes-isoles", "/comptes-de-service", "/constats", "/"],
      ecrire: async (operateur) => {
        // Les trois écritures tiennent ensemble ou pas du tout. Séparées, une panne après
        // la première laisserait une machine déclarée que rien ne porte, et son compte
        // dans la file d'où l'on vient : deux moitiés de geste, dont aucune ne dit
        // qu'elle attend l'autre.
        await prisma.$transaction(async (tx) => {
          const compte = await tx.serviceAccount.create({
            data: declaration,
            select: { id: true },
          });

          const rattachees = await tx.externalIdentity.updateMany({
            where: { id: identite.id, ...ENCORE_A_TRANCHER },
            data: { serviceAccountId: compte.id, personId: null, matchMethod: "DECLARED" },
          });
          if (rattachees.count !== 1) {
            throw new CompteDejaTranche();
          }

          await fermerLesConstatsResolus(
            tx,
            identite.id,
            `rattaché à ${declaration.key}`,
            operateur,
            lot,
          );
        });

        // Hors de la transaction, parce que le journal n'en fait pas partie : il s'écrit
        // sans être attendu, pour qu'une panne du journal ne fasse jamais échouer
        // l'action. L'y laisser aurait suggéré qu'il s'annule avec elle.
        //
        // Le compte de service porte la trace de sa déclaration ; l'identité, elle, n'en
        // aurait aucune, et c'est elle qu'on retrouve en cherchant ce qu'un compte
        // constaté est devenu.
        audit({
          actorKind: "HUMAN",
          actorUsername: operateur.username,
          action: "identite.rattachement",
          targetType: "identite",
          targetId: `${identite.provider}:${identite.handle}`,
          ...(lot ? { correlationId: lot } : {}),
          after: {
            cible: declaration.key,
            methode: "DECLARED",
            voie: operateur.voie,
            ...(lot ? { lot } : {}),
          },
          result: "SUCCESS",
        });
      },
    });
  } catch (cause: unknown) {
    // Deux saisies simultanées lisent la même absence avant que l'une n'écrive. Le refus
    // de la base est alors le bon, et le rendre comme une panne enverrait chercher un
    // incident là où il n'y a qu'une clé déjà prise. Le même message que le contrôle
    // préalable, et pour la même raison : les deux chemins mènent au même état, où le
    // rattachement reste ouvert, et un message qui tairait ce recours se lirait comme
    // une impasse.
    if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === "P2002") {
      return { erreur: cleDejaPrise(declaration.key) };
    }
    if (cause instanceof CompteDejaTranche) {
      return { erreur: TRAITE_AILLEURS };
    }
    throw cause;
  }

  return null;
}

export interface Detenteur {
  /** `username` d'une fiche ou clé d'un compte de service, tel que la trace le nomme. */
  cible: string;
  vers: { personId: string } | { serviceAccountId: string };
  /** Refuse, avec ce message, une fiche qui porte déjà un autre compte. */
  refusSiDejaPorteuse?: string;
}

async function porteUnAutreCompte(
  client: Pick<Prisma.TransactionClient, "externalIdentity">,
  personId: string,
  identiteId: string,
): Promise<boolean> {
  const autres = await client.externalIdentity.count({
    where: { personId, vanishedAt: null, id: { not: identiteId } },
  });
  return autres > 0;
}

export async function rattacherAuDetenteur(
  identite: IdentiteIsolee,
  { cible, vers, refusSiDejaPorteuse }: Detenteur,
  lot: string,
): Promise<Refus> {
  const ficheAExclusivite = refusSiDejaPorteuse !== undefined && "personId" in vers;
  if (ficheAExclusivite && (await porteUnAutreCompte(prisma, vers.personId, identite.id))) {
    return { erreur: refusSiDejaPorteuse };
  }

  try {
    await actionTracee({
      action: "identite.rattachement",
      targetType: "identite",
      targetId: `${identite.provider}:${identite.handle}`,
      correlationId: lot,
      after: { cible, methode: "DECLARED", lot },
      revalider: ["/comptes-isoles", "/personnes", "/comptes-de-service", "/constats", "/"],
      ecrire: async (operateur) => {
        await prisma.$transaction(async (tx) => {
          if (ficheAExclusivite) {
            // Deux lots simultanés compteraient chacun zéro autre compte. Le compte se
            // verrouille avant la fiche, dans l'ordre où un rattachement seul les prend.
            await tx.$queryRaw`SELECT id FROM "ExternalIdentity" WHERE id = ${identite.id} FOR UPDATE`;
            await tx.$queryRaw`SELECT id FROM "Person" WHERE id = ${vers.personId} FOR UPDATE`;
            if (await porteUnAutreCompte(tx, vers.personId, identite.id)) {
              throw new FicheDejaPorteuse();
            }
          }
          const rattachees = await tx.externalIdentity.updateMany({
            where: { id: identite.id, ...ENCORE_A_TRANCHER },
            data: {
              personId: null,
              serviceAccountId: null,
              ...vers,
              matchMethod: "DECLARED",
            },
          });
          if (rattachees.count !== 1) {
            throw new CompteDejaTranche();
          }
          await fermerLesConstatsResolus(tx, identite.id, `rattaché à ${cible}`, operateur, lot);
        });
      },
    });
  } catch (cause: unknown) {
    if (cause instanceof CompteDejaTranche) {
      return { erreur: TRAITE_AILLEURS };
    }
    if (cause instanceof FicheDejaPorteuse && refusSiDejaPorteuse !== undefined) {
      return { erreur: refusSiDejaPorteuse };
    }
    throw cause;
  }
  return null;
}
