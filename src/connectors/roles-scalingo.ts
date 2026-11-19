import type { ScopeCollaboration } from "./scalingo";

export type RoleScalingo = ScopeCollaboration["role"] | "owner";

/**
 * Les rôles que la collecte écrit, dits en français.
 *
 * À part du connecteur parce qu'un composant client la charge, et que le connecteur porte
 * `fetch`, Zod et un catalogue de chemins qui n'ont rien à faire dans un paquet d'interface.
 *
 * Les deux rôles qui s'accordent viennent du connecteur par son type, et non par une copie :
 * c'est lui qui décide ce qu'un octroi peut demander. La propriété s'ajoute à la main parce
 * qu'aucun octroi ne la demande, Scalingo ne sachant pas l'accorder, alors que la collecte
 * l'écrit.
 *
 * La table est exhaustive et sa clé est l'union elle-même : sous `@tsconfig/strictest`, une
 * union de littéraux n'est pas une signature d'index, si bien qu'un rôle ajouté casse le
 * typecheck au lieu de tomber dans un repli qui afficherait `limited` à qui décide d'une
 * coupure.
 */
export const LIBELLE_ROLE_SCALINGO: Record<RoleScalingo, string> = {
  owner: "Propriétaire",
  collaborator: "Collaborateur",
  limited: "Collaborateur limité",
};
