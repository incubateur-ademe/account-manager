import { describe, expect, it } from "vitest";

import { VERSION_DU_RELEVE } from "./teams";

/**
 * Le relevé vient du bot Teams de l'incubateur, qui change de forme à son rythme et le dit
 * par `schemaVersion`. Ce test est l'endroit où une version neuve se verrait avant que la
 * collecte ne refuse de lire, et où la forme réelle se confronte à ce que le connecteur
 * attend : il a été écrit depuis le code source du bot, sans jeton sous la main.
 *
 * Il lit `process.env` et jamais `env` : passer par le schéma exigerait une base de
 * données pour vérifier la forme d'une réponse distante.
 */
const BASE = (process.env["TEAMS_BOT_URL"] ?? "").replace(/\/+$/, "");
const JETON = process.env["TEAMS_BOT_TOKEN"] ?? "";

function lire(jeton: string): Promise<Response> {
  return fetch(`${BASE}/account-manager/snapshot`, {
    headers: { authorization: `Bearer ${jeton}`, accept: "application/json" },
  });
}

// S'ignore proprement sans jeton, de sorte que `pnpm test` reste exécutable sans secret.
describe.skipIf(!BASE || !JETON)("la forme du relevé du bot Teams n'a pas changé", () => {
  it("rend l'équipe, ses membres et leurs accès, sous la version que le connecteur lit", async () => {
    const reponse = await lire(JETON);

    expect(reponse.ok, `le bot a répondu ${reponse.status}`).toBe(true);
    const releve = (await reponse.json()) as Record<string, unknown>;
    expect(releve["schemaVersion"]).toBe(VERSION_DU_RELEVE);
    expect(["ok", "partial", "failed"]).toContain(releve["status"]);

    for (const identite of releve["identities"] as Record<string, unknown>[]) {
      expect(typeof identite["id"]).toBe("string");
      expect(Array.isArray(identite["emails"])).toBe(true);
    }
    const ressources = releve["resources"] as Record<string, unknown>[];
    expect(ressources.some((ressource) => ressource["kind"] === "team")).toBe(true);
    for (const acces of releve["grants"] as Record<string, unknown>[]) {
      expect(typeof acces["identity"]).toBe("string");
      expect(typeof acces["resource"]).toBe("string");
      expect(["owner", "member", "guest"]).toContain(acces["role"]);
      expect(["present", "pending"]).toContain(acces["state"]);
    }
    // Sans total annoncé, rien ne distingue une liste complète d'une liste tronquée.
    for (const total of releve["totals"] as Record<string, unknown>[]) {
      expect(typeof total["teamId"]).toBe("string");
      expect(typeof total["members"]).toBe("number");
    }
  });

  it("refuse un jeton inconnu au lieu de rendre un relevé vide", async () => {
    const reponse = await lire("jeton-inconnu");

    expect(reponse.status).toBe(401);
  });
});
