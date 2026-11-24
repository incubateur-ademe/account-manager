import { PREFIXE_INVITATION } from "@/core/inventaire";

/** Le rôle d'un accès qui n'attend qu'une acceptation, sous le préfixe que le socle compte. */
export function enAttente(role: string): string {
  return `${PREFIXE_INVITATION}${role}`;
}

/**
 * Le `libelleDuRole` d'un connecteur dont les rôles tiennent dans une table fermée, et dont
 * une invitation porte le rôle qu'elle ouvrira. `Object.hasOwn` et non un accès direct : un
 * rôle nommé « constructor » rendrait un membre du prototype.
 */
export function nommerLesRolesEtLeurAttente(
  table: Readonly<Record<string, string>>,
): (role: string) => string {
  return (role) => {
    const attend = role.startsWith(PREFIXE_INVITATION);
    const nu = attend ? role.slice(PREFIXE_INVITATION.length) : role;
    const libelle = Object.hasOwn(table, nu) ? table[nu] : undefined;
    if (libelle === undefined) {
      return role;
    }
    return attend ? `${libelle}, invitation en attente` : libelle;
  };
}
