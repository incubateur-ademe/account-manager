import { z } from "zod";
import { parametresCanoniques } from "@/core/plan";
import type { Profil } from "@/core/policy";
import type { StepDirection } from "@/generated/prisma/enums";

const scopeSchema = z.record(z.string(), z.unknown());

const entreeSchema = z.union([
  z.strictObject({
    system: z.string().min(1),
    scope: scopeSchema,
    expiresInDays: z.number().int().positive().optional(),
  }),
  z.strictObject({
    system: z.string().min(1),
    scopeAChoisir: z.literal(true),
    expiresInDays: z.number().int().positive().optional(),
  }),
]);

const sortieSchema = z.strictObject({ system: z.string().min(1).optional() });

/** L'accès qu'une étape d'entrée ouvre. Un scope nul se choisit à l'application du modèle. */
export interface AccesOuvert {
  sens: "ENTRY";
  systeme: string;
  scope: Record<string, unknown> | null;
  expiresInDays?: number | undefined;
}

/** Ce qu'une étape de sortie autorise à retirer. Un système nul les vise tous. */
export interface AccesRetire {
  sens: "EXIT";
  systeme: string | null;
}

export type AccesDEtape = AccesOuvert | AccesRetire;

/**
 * Relit l'accès d'une étape stockée, et lève quand il ne se comprend pas.
 *
 * La forme dépend du sens de l'étape. Une étape neutre qui en porte un est refusée : le
 * lire en silence ouvrirait ou couperait un accès sous une étape qui dit n'en rien faire.
 */
export function lireAccesDEtape(sens: StepDirection, brut: unknown): AccesDEtape | null {
  if (brut === null || brut === undefined) {
    return null;
  }

  switch (sens) {
    case "ENTRY": {
      const lu = entreeSchema.parse(brut);
      return {
        sens,
        systeme: lu.system,
        scope: "scope" in lu ? lu.scope : null,
        ...(lu.expiresInDays === undefined ? {} : { expiresInDays: lu.expiresInDays }),
      };
    }
    case "EXIT":
      return { sens, systeme: sortieSchema.parse(brut).system ?? null };
    case "NEUTRAL":
      throw new Error("Une étape neutre n'ouvre ni ne retire aucun accès.");
  }
}

/** La forme stockée d'un accès d'étape, inverse de `lireAccesDEtape`. */
export function accesAStocker(acces: AccesDEtape): Record<string, unknown> {
  if (acces.sens === "EXIT") {
    return acces.systeme === null ? {} : { system: acces.systeme };
  }

  return {
    system: acces.systeme,
    ...(acces.scope === null ? { scopeAChoisir: true } : { scope: acces.scope }),
    ...(acces.expiresInDays === undefined ? {} : { expiresInDays: acces.expiresInDays }),
  };
}

/** Une étape du modèle dont le geste revient à un connecteur. */
export interface EtapeAAcces {
  cle: string;
  titre: string;
  acces: AccesDEtape;
}

const choixSchema = z.strictObject({
  acces: z
    .array(
      z.strictObject({ profil: z.string().min(1), systeme: z.string().min(1), scope: scopeSchema }),
    )
    .default([]),
  scopes: z.array(z.strictObject({ etape: z.string().min(1), scope: scopeSchema })).default([]),
  retraits: z.array(z.string().min(1)).default([]),
});

/** Ce qui a été coché en appliquant un modèle, figé sur le dossier. */
export type ChoixDAcces = z.infer<typeof choixSchema>;

export const AUCUN_CHOIX: ChoixDAcces = { acces: [], scopes: [], retraits: [] };

export function lireChoixDAcces(brut: unknown): ChoixDAcces {
  return brut === null || brut === undefined ? AUCUN_CHOIX : choixSchema.parse(brut);
}

function scopeLisible(scope: unknown): Record<string, unknown> {
  const lu = scopeSchema.safeParse(scope);
  return lu.success ? lu.data : {};
}

/** Ce qui désigne un accès de profil d'un écran à l'autre, l'ordre des clés du scope n'y comptant pas. */
export function cleDAccesDeProfil(profil: string, systeme: string, scope: unknown): string {
  return [profil, systeme, parametresCanoniques(scopeLisible(scope))].join(" ");
}

/**
 * Les profils réduits aux accès cochés.
 *
 * Un accès coché que la politique ne porte plus disparaît, ce qui change l'empreinte et
 * périme le plan : l'ouvrir quand même appliquerait une règle retirée depuis.
 */
export function profilsRetenus(profils: readonly Profil[], choix: ChoixDAcces): readonly Profil[] {
  const coches = new Set(
    choix.acces.map(({ profil, systeme, scope }) => cleDAccesDeProfil(profil, systeme, scope)),
  );

  return profils
    .map((profil) => ({
      ...profil,
      accesses: profil.accesses.filter(({ system, scope }) =>
        coches.has(cleDAccesDeProfil(profil.key, system, scope)),
      ),
    }))
    .filter(({ accesses }) => accesses.length > 0);
}

/**
 * Les étapes d'entrée, présentées comme autant de profils d'un seul accès.
 *
 * Un profil par étape, et non un seul pour toutes : deux étapes qui visent la même cible se
 * dédoublonnent alors à l'échéance la plus courte, là où deux accès d'un même profil sont refusés.
 */
export function profilsDesEtapes(
  etapes: readonly EtapeAAcces[],
  choix: ChoixDAcces,
): { profils: readonly Profil[]; sansScope: readonly EtapeAAcces[] } {
  const choisis = new Map(choix.scopes.map(({ etape, scope }) => [etape, scope]));
  const profils: Profil[] = [];
  const sansScope: EtapeAAcces[] = [];

  for (const etape of etapes) {
    if (etape.acces.sens !== "ENTRY") {
      continue;
    }

    const scope = etape.acces.scope ?? choisis.get(etape.cle);

    if (scope === undefined) {
      sansScope.push(etape);
      continue;
    }

    profils.push({
      key: `etape:${etape.cle}`,
      label: etape.titre,
      accesses: [
        {
          system: etape.acces.systeme,
          scope,
          ...(etape.acces.expiresInDays === undefined
            ? {}
            : { expiresInDays: etape.acces.expiresInDays }),
        },
      ],
    } as Profil);
  }

  return { profils, sansScope };
}

/** Vrai quand une étape de sortie du modèle autorise à retirer un accès sur ce système. */
export function retraitCouvert(etapes: readonly EtapeAAcces[], systeme: string): boolean {
  return etapes.some(
    ({ acces }) => acces.sens === "EXIT" && (acces.systeme === null || acces.systeme === systeme),
  );
}
