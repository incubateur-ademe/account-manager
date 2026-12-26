"use server";

import { randomUUID } from "node:crypto";

import { after } from "next/server";

import { connecteur } from "@/connectors";
import { ampleurMesurable, estFamilleDeChute } from "@/core/collecte";
import { NOMMAGE } from "@/lib/acces";
import { actionTracee } from "@/lib/actions";
import { deconnecter, prisma } from "@/lib/db";
import { requireOperateur } from "@/lib/session";
import { collecteEnCours, executerSync } from "@/lib/sync/executer";

import { blocagesDuMoment } from "./blocages";

export interface EtatLancement {
  message?: string;
  erreur?: string;
}

/**
 * Une collecte dure de trente à soixante secondes : l'attendre exposerait la requête
 * au délai du proxy, et un onglet fermé laisserait le travail sans destinataire.
 * `after` la lance une fois la réponse envoyée, dans le même processus.
 *
 * Deux verrous, parce qu'ils ne couvrent pas la même chose. Celui en mémoire arrête
 * le double clic, dans la seconde qui sépare le clic de l'ouverture du premier run.
 * Celui en base arrête ce qui tourne encore et survit à un rechargement de page.
 */
let lancementEnCours = false;

export async function lancerCollecte(
  _etat: EtatLancement | null,
  formData: FormData,
): Promise<EtatLancement> {
  await requireOperateur();

  const choisis = [...new Set(formData.getAll("systeme").map(String))];
  if (choisis.some((cle) => connecteur(cle) === undefined)) {
    return { erreur: "Un des systèmes choisis n'est pas dans la liste. Rechargez la page." };
  }
  const systemes = choisis.length > 0 ? choisis : null;

  const maintenant = new Date();

  if (lancementEnCours) {
    return { erreur: "Une collecte vient d'être lancée." };
  }

  const enCours = await collecteEnCours(maintenant);
  if (enCours) {
    const minutes = Math.floor((maintenant.getTime() - enCours.depuis.getTime()) / 60_000);
    return {
      erreur: `Une collecte est déjà en cours depuis ${minutes} minute${minutes > 1 ? "s" : ""} (${NOMMAGE.systeme(enCours.provider)}).`,
    };
  }

  const correlationId = randomUUID();
  lancementEnCours = true;

  await actionTracee({
    action: "sync.lancement",
    targetType: "collecte",
    targetId: correlationId,
    after: { declenchement: "manuel", ...(systemes ? { systemes } : {}) },
    revalider: ["/collectes", "/"],
    attendreLaTrace: true,
    ecrire: async () => {
      after(async () => {
        try {
          /*
           * Le détail par étape n'existe nulle part ailleurs : la base garde les
           * runs, les constats et le journal d'audit, pas « 241 personnes, 0 créées,
           * 241 mises à jour », qui est ce qu'on lit quand une collecte se comporte
           * bizarrement. Sa place est donc dans les journaux du conteneur, au même
           * endroit que ceux de la collecte nocturne.
           */
          await executerSync(
            new Date(),
            correlationId,
            (ligne) => {
              // biome-ignore lint/suspicious/noConsole: sortie de collecte, voir ci-dessus
              console.log(ligne);
            },
            systemes,
          );
        } catch (error: unknown) {
          console.error("[sync] échec non rattrapé", error);
        } finally {
          lancementEnCours = false;
          await deconnecter().catch(() => undefined);
        }
      });
    },
  });

  return { message: "Collecte lancée." };
}

export type EtatAutorisation = { erreur: string } | null;

/**
 * Lève une fois le garde-fou de chute pour un fournisseur.
 *
 * Le garde-fou refuse de dater des disparitions quand une collecte perd une part
 * excessive de ce qu'elle connaissait, et il a raison : sans lui, une lecture qui
 * échoue à moitié ferait disparaître des gens. Mais quand la chute vient de données
 * que ce refus empêche justement de nettoyer, il se maintient lui-même et plus aucune
 * disparition n'est jamais datée pour ce système.
 *
 * Sur le périmètre, il se maintient par un autre chemin et sans même que des données
 * soient en cause : la référence est l'effectif du dernier passage complet, le refus
 * dégrade le passage qui le prononce, donc un passage dégradé ne devient jamais ce
 * relevé, donc la chute se rejoue contre l'effectif d'avant. Une chute réelle qui dure
 * n'y a aucune autre issue que celle-ci, et elle gèle du même coup tout ce qui
 * s'adosse au relevé.
 *
 * L'autorisation ne vaut que pour un passage, et elle est nominative : c'est une
 * décision, pas un réglage. Rien n'est écrit ici sur les accès eux-mêmes, c'est la
 * prochaine collecte qui conclura, avec ce que ses propres yeux auront vu.
 *
 * Elle emporte les nombres du refus, celui de ce que la datation toucherait compris, et
 * c'est ce dernier qui dit ce qui arrivera à des personnes : les deux autres comparent
 * des tailles de listes, et leur écart est plus étroit que le geste.
 *
 * Cette action ne croit aucun de ceux qu'on lui poste : elle recalcule le blocage par la
 * fonction même dont l'écran se sert, et refuse tout ce qui ne correspond pas. Les croire
 * ferait de ce formulaire la porte par laquelle on écrit l'ampleur de son choix, et la
 * borne qui mesure la chute du soir mesurerait contre elle. Les recalculer ferme du même geste
 * la décision prise depuis un onglet que le passage du soir a périmé : la page ne se
 * rafraîchit pas toute seule, et une opératrice qui tranche sur des nombres vieux d'une
 * nuit doit l'apprendre ici plutôt que de le découvrir dans une datation en bloc.
 *
 * Elle refuse de même ce qui ne se mesure pas. Un passage dont le comptage n'a pas
 * abouti n'annonce aucune ampleur, et l'accueillir quand même occuperait la seule place
 * disponible d'une ligne que la collecte écartera : l'écran interdit une seconde
 * décision tant que la première attend, si bien que l'accepter fermerait la sortie
 * jusqu'à la nuit suivante au lieu de dire ce qui manque.
 */
export async function autoriserDatation(
  _etat: EtatAutorisation,
  formData: FormData,
): Promise<EtatAutorisation> {
  await requireOperateur();

  const provider = String(formData.get("provider") ?? "").trim();
  const famille = String(formData.get("famille") ?? "").trim();
  const raison = String(formData.get("raison") ?? "").trim();
  const observe = entierPoste(formData, "observe");
  const reference = entierPoste(formData, "reference");
  const datables = entierPoste(formData, "datables");

  if (!estFamilleDeChute(famille)) {
    return { erreur: "Cette famille de garde-fou n'est pas dans la liste. Rechargez la page." };
  }
  if (!provider) {
    return { erreur: "Aucun système n'a été choisi. Rechargez la page." };
  }
  if (raison.length < 3) {
    return {
      erreur: "Indiquez pourquoi cette chute est légitime.",
    };
  }

  const montre = (await blocagesDuMoment()).find(
    (blocage) => blocage.provider === provider && blocage.famille === famille,
  );
  if (!montre) {
    return {
      erreur: "Ce garde-fou ne bloque plus rien. Rechargez la page.",
    };
  }
  if (!ampleurMesurable(montre)) {
    return {
      erreur:
        "La dernière collecte n'a pas pu compter combien de personnes une datation ferait partir. Reprenez quand ce nombre sera de nouveau annoncé.",
    };
  }
  if (
    montre.observe !== observe ||
    montre.reference !== reference ||
    (montre.datables ?? null) !== datables
  ) {
    return {
      erreur:
        "La chute a changé depuis l'affichage de cette page. Rechargez-la et décidez sur les nombres du jour.",
    };
  }

  const dejaPosee = await prisma.scopeDropOverride.findFirst({
    where: { provider, famille, consumedAt: null },
    select: { id: true },
  });
  if (dejaPosee) {
    return { erreur: "Une autorisation attend déjà la prochaine lecture de ce système." };
  }

  await actionTracee({
    action: "sync.gardefou.autorise",
    targetType: "system",
    targetId: provider,
    after: { famille, raison, observe, reference, datables },
    revalider: ["/collectes"],
    ecrire: async (operateur) => {
      await prisma.scopeDropOverride.create({
        data: {
          provider,
          famille,
          reason: raison,
          createdBy: operateur.username,
          observe,
          reference,
          datables,
        },
      });
    },
  });

  return null;
}

/** Un entier tel que l'écran l'a posté, ou rien. */
function entierPoste(formData: FormData, champ: string): number | null {
  const brut = formData.get(champ);
  return typeof brut === "string" && /^\d+$/.test(brut) ? Number(brut) : null;
}
