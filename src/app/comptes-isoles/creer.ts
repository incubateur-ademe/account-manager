"use server";

import { REVUE_PAR_DEFAUT } from "@/core/compte-de-service";
import { identifiantReserve, normaliserIdentifiant } from "@/core/fiche-manuelle";
import { actionTracee } from "@/lib/actions";
import {
  CompteDejaTranche,
  declarerPourCompte,
  ENCORE_A_TRANCHER,
  fermerLesConstatsResolus,
  identiteATraiter,
} from "@/lib/compte-isole";
import { prisma } from "@/lib/db";
import { webEnv } from "@/lib/env";
import { requireOperateur } from "@/lib/session";

export type EtatCreation = { erreur: string } | null;

/**
 * Crée la fiche d'une personne que l'espace-membre ne connaît pas, et lui rattache
 * le compte qui l'a fait découvrir.
 *
 * Elle n'a pas d'échéance, et c'est voulu : elle n'existe que par ce compte, et vit
 * donc tant qu'il est observé. Lui inventer une date de fin reviendrait à prétendre
 * savoir quelque chose qu'aucune source ne dit.
 */
export async function creerFichePourCompte(
  _etat: EtatCreation,
  formData: FormData,
): Promise<EtatCreation> {
  await requireOperateur();

  const id = String(formData.get("id") ?? "").trim();
  const nom = String(formData.get("nom") ?? "").trim();

  if (nom.length < 3) {
    return { erreur: "Indiquez le nom de la personne." };
  }

  const username = normaliserIdentifiant(nom);
  if (username.length < 3) {
    return { erreur: "Ce nom ne donne pas d'identifiant exploitable." };
  }

  const reserve = identifiantReserve(username, webEnv.OPERATORS, webEnv.BREAK_GLASS_USERNAMES);
  if (reserve !== null) {
    return { erreur: reserve };
  }

  const identite = await identiteATraiter(id);
  if ("erreur" in identite) {
    return identite;
  }

  const existante = await prisma.person.findUnique({
    where: { username },
    select: { username: true },
  });
  if (existante) {
    return { erreur: `La fiche « ${username} » existe déjà. Rattachez-lui ce compte.` };
  }

  await actionTracee({
    action: "personne.creation",
    targetType: "personne",
    targetId: username,
    after: { nom, compte: `${identite.provider}:${identite.handle}` },
    revalider: ["/comptes-isoles", "/personnes", "/constats", "/"],
    ecrire: async (operateur) => {
      await prisma.$transaction(async (tx) => {
        const now = new Date();
        const personne = await tx.person.create({
          data: {
            username,
            usernameFabricated: true,
            fullname: nom,
            attachment: "NONE",
            source: "LOCAL",
            startups: [],
            firstSeenAt: now,
            lastSeenAt: now,
          },
          select: { id: true },
        });

        const rattachees = await tx.externalIdentity.updateMany({
          where: { id: identite.id, ...ENCORE_A_TRANCHER },
          data: { personId: personne.id, matchMethod: "DECLARED" },
        });
        if (rattachees.count !== 1) {
          throw new CompteDejaTranche();
        }

        await fermerLesConstatsResolus(tx, identite.id, `fiche créée pour ${username}`, operateur);
      });
    },
  });

  return null;
}

/**
 * Déclare le compte machine qu'un compte isolé vient de faire découvrir, et lui rattache
 * ce compte dans le même geste.
 *
 * Ce chemin existe parce que l'autre était le seul : découvrir un bot dans la file et
 * n'avoir sous la main que « créer une fiche » conduit à lui en fabriquer une, et une
 * fiche fabriquée à tort ne se supprime depuis aucun écran. La question se pose donc
 * avant, quand y répondre ne coûte rien.
 *
 * Le rattachement et la déclaration ne se séparent pas : un compte de service déclaré
 * sans son compte constaté laisse ce dernier dans la file, et c'est précisément de là
 * qu'on vient.
 */
export async function declarerCompteDeServicePourCompte(
  _etat: EtatCreation,
  formData: FormData,
): Promise<EtatCreation> {
  await requireOperateur();

  const id = String(formData.get("id") ?? "").trim();

  const identite = await identiteATraiter(id);
  if ("erreur" in identite) {
    return identite;
  }

  return declarerPourCompte(identite, {
    key: String(formData.get("key") ?? ""),
    label: String(formData.get("label") ?? ""),
    purpose: String(formData.get("purpose") ?? ""),
    ownerUsername: String(formData.get("ownerUsername") ?? ""),
    reviewEveryDays: Number(formData.get("reviewEveryDays") ?? REVUE_PAR_DEFAUT),
  });
}
