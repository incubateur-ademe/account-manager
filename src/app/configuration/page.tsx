import { fr } from "@codegouvfr/react-dsfr";
import { Alert } from "@codegouvfr/react-dsfr/Alert";
import { Table } from "@codegouvfr/react-dsfr/Table";

import { cheminsConnus, lire, type Niveau } from "@/core/configuration";
import { policySchema } from "@/core/policy";
import {
  policy,
  politiqueEntierementParDefaut,
  provenancesDeLaPolitique,
  variablesInconnues,
} from "@/lib/policy";
import { requireOperateur } from "@/lib/session";

import { Reglages } from "./Reglages";

export const metadata = { title: "Configuration" };

const LIBELLE: Record<
  Niveau | "defaut",
  { libelle: string; severite: "info" | "success" | "new" }
> = {
  defaut: { libelle: "défaut", severite: "info" },
  environnement: { libelle: "environnement", severite: "info" },
  fichier: { libelle: "fichier", severite: "new" },
  base: { libelle: "réglé ici", severite: "success" },
};

/**
 * Les garde-fous, nommés parce qu'ils sont absents. Quelqu'un qui cherche à couper les
 * écritures ou à s'ajouter aux opérateurs doit trouver ici pourquoi il ne peut pas, plutôt
 * que de conclure que l'écran est incomplet.
 */
const GARDE_FOUS = [
  ["ACTIONS_ENABLED", "autorise ou interdit toute écriture sur un système tiers"],
  ["OPERATORS", "personnes autorisées à ouvrir l'outil et à exécuter un plan"],
  ["BREAK_GLASS_USERNAMES", "personnes autorisées hors de cette liste, avec trace au journal"],
  ["DATABASE_URL", "connexion à la base"],
  ["AUTH_SECRET", "la signature des sessions"],
  ["les credentials des connecteurs", "accès aux systèmes tiers"],
] as const;

function affiche(valeur: unknown): string {
  if (valeur === undefined) {
    return "";
  }
  return Array.isArray(valeur) ? valeur.join(", ") : String(valeur);
}

export default async function Configuration() {
  await requireOperateur();

  const reglages = policy() as unknown as Record<string, unknown>;
  const provenances = new Map(
    provenancesDeLaPolitique().map((provenance) => [provenance.chemin, provenance.niveau]),
  );
  const inconnues = variablesInconnues();

  return (
    <main className={fr.cx("fr-container", "fr-my-6w")}>
      <h1>Configuration</h1>

      <p className={fr.cx("fr-text--sm")}>
        Valeurs appliquées et leur origine. Un réglage fait ici l'emporte sur le fichier de
        politique, qui l'emporte sur l'environnement. Lever un réglage rend la valeur du niveau
        précédent.
      </p>

      {politiqueEntierementParDefaut() ? (
        <Alert
          as="h2"
          severity="warning"
          title="Aucune politique trouvée"
          description="Ni fichier, ni variable CONFIG_, ni réglage ici. Les valeurs par défaut s'appliquent et le périmètre ne suit personne. Vérifiez POLICY_DIR."
          className={fr.cx("fr-mb-4w")}
        />
      ) : null}

      {inconnues.length > 0 ? (
        <Alert
          as="h2"
          severity="warning"
          title="Variables d'environnement sans effet"
          description={`${inconnues.join(", ")} : aucun réglage ne porte ce nom.`}
          className={fr.cx("fr-mb-4w")}
        />
      ) : null}

      <Reglages
        lignes={cheminsConnus(policySchema).map((connu) => {
          const niveau = provenances.get(connu.chemin) ?? "defaut";

          return {
            chemin: connu.chemin,
            variable: connu.variable,
            forme: connu.forme,
            valeur: affiche(lire(reglages, connu.chemin)),
            niveau,
            severite: LIBELLE[niveau].severite,
            provenance: LIBELLE[niveau].libelle,
          };
        })}
      />

      <h2 className={fr.cx("fr-h4", "fr-mt-6w")}>Réglages de l'environnement</h2>

      <p className={fr.cx("fr-text--sm")}>
        Ces valeurs se changent uniquement dans l'environnement du déploiement.
      </p>

      <Table
        fixed
        caption="Garde-fous et branchement"
        headers={["Nom", "Rôle"]}
        data={GARDE_FOUS.map(([nom, quoi]) => [
          <code key="n">{nom}</code>,
          <span key="q" className={fr.cx("fr-text--sm")}>
            {quoi}
          </span>,
        ])}
      />
    </main>
  );
}
