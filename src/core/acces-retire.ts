/**
 * Ce qu'une étape de retrait dit de l'accès qu'elle vise, dans des paramètres plats.
 *
 * Les rôles gardés s'écrivent parce qu'un compte peut en porter plusieurs sur une même ressource :
 * sans eux, le relevé d'un rôle conservé se lirait comme un retrait qui n'a pas eu lieu.
 */
export interface AccesRetireVise {
  readonly ressource: string;
  readonly compte: string;
  readonly role: string;
  readonly gardes: readonly string[];
}

export const accesRetireEcrit = (vise: AccesRetireVise): Record<string, string> => ({
  ressource: vise.ressource,
  compteRetire: vise.compte,
  roleRetire: vise.role,
  rolesGardes: JSON.stringify([...new Set(vise.gardes)].sort()),
});

export function accesRetireLu(params: Readonly<Record<string, unknown>>): AccesRetireVise | null {
  const { ressource, compteRetire, roleRetire, rolesGardes } = params;
  if (
    typeof ressource !== "string" ||
    typeof compteRetire !== "string" ||
    typeof roleRetire !== "string" ||
    typeof rolesGardes !== "string"
  ) {
    return null;
  }
  return {
    ressource,
    compte: compteRetire,
    role: roleRetire,
    gardes: JSON.parse(rolesGardes) as string[],
  };
}
