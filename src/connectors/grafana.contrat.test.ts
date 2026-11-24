import { describe, expect, it } from "vitest";

/**
 * Le connecteur a été écrit depuis la documentation de l'API de Grafana, sans instance sous
 * la main. Ce test est l'endroit où la forme réelle des réponses se confronte à ce qu'il
 * attend, et où un changement se verrait avant que la collecte n'écarte les comptes : Grafana
 * 13 a cessé de faire évoluer ces routes au profit d'une nouvelle API.
 *
 * Il lit `process.env` et jamais `env` : passer par le schéma exigerait une base de
 * données pour vérifier la forme d'une réponse distante.
 */
const BASE = (process.env["GRAFANA_URL"] ?? "").replace(/\/+$/, "");
const JETON = process.env["GRAFANA_TOKEN"] ?? "";

function lire(chemin: string): Promise<Response> {
  return fetch(`${BASE}${chemin}`, {
    headers: { authorization: `Bearer ${JETON}`, accept: "application/json" },
  });
}

// S'ignore proprement sans jeton, de sorte que `pnpm test` reste exécutable sans secret.
describe.skipIf(!BASE || !JETON)("la forme des réponses de Grafana n'a pas changé", () => {
  it("rend les comptes de l'organisation avec leur rôle, dont au moins un administrateur", async () => {
    const reponse = await lire("/api/org/users");

    expect(reponse.ok, `l'API a répondu ${reponse.status}`).toBe(true);
    const comptes = (await reponse.json()) as Record<string, unknown>[];
    expect(Array.isArray(comptes)).toBe(true);

    for (const compte of comptes) {
      expect(typeof compte["orgId"]).toBe("number");
      expect(typeof compte["userId"]).toBe("number");
      expect(typeof compte["login"]).toBe("string");
      expect(typeof compte["email"]).toBe("string");
      expect(typeof compte["role"]).toBe("string");
    }
    expect(comptes.some((compte) => compte["role"] === "Admin")).toBe(true);
    // Hors documentation : le jour où il disparaît, les comptes désactivés passent pour actifs.
    expect(comptes.every((compte) => typeof compte["isDisabled"] === "boolean")).toBe(true);
  });

  it("rend les équipes avec un total annoncé, et leurs membres par identifiant de compte", async () => {
    const reponse = await lire("/api/teams/search?perpage=100&page=1");

    expect(reponse.ok, `l'API a répondu ${reponse.status}`).toBe(true);
    const corps = (await reponse.json()) as { teams?: unknown; totalCount?: unknown };
    expect(Array.isArray(corps.teams)).toBe(true);
    // Sans total annoncé, rien ne distingue une liste complète d'une liste tronquée.
    expect(typeof corps.totalCount).toBe("number");

    const equipes = corps.teams as Record<string, unknown>[];
    for (const equipe of equipes) {
      expect(typeof equipe["id"]).toBe("number");
      expect(typeof equipe["name"]).toBe("string");
    }

    const [premiere] = equipes;
    if (premiere) {
      const membres = await lire(`/api/teams/${String(premiere["id"])}/members`);
      expect(membres.ok, `l'API a répondu ${membres.status}`).toBe(true);
      for (const membre of (await membres.json()) as Record<string, unknown>[]) {
        expect(typeof membre["userId"]).toBe("number");
      }
    }
  });

  it("refuse un jeton inconnu au lieu de rendre une liste vide", async () => {
    const reponse = await fetch(`${BASE}/api/org/users`, {
      headers: { authorization: "Bearer jeton-inconnu", accept: "application/json" },
    });

    expect(reponse.status).toBe(401);
  });
});
