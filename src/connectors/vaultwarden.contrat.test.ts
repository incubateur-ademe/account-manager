import { describe, expect, it } from "vitest";

/**
 * Vaultwarden ne sert pas l'API publique de Bitwarden. Le connecteur lit celle de son client,
 * que rien ne documente ni ne versionne, et il a été écrit depuis le code source du serveur,
 * sans instance sous la main. Ce test est l'endroit où la forme réelle des réponses se
 * confronte à ce qu'il attend, et où une montée de version se verrait avant que la collecte
 * n'écarte les membres.
 *
 * Il lit `process.env` et jamais `env` : passer par le schéma exigerait une base de
 * données pour vérifier la forme d'une réponse distante.
 */
const BASE = (process.env["VAULTWARDEN_URL"] ?? "").replace(/\/+$/, "");
const IDENTIFIANT = process.env["VAULTWARDEN_CLIENT_ID"] ?? "";
const SECRET = process.env["VAULTWARDEN_CLIENT_SECRET"] ?? "";
const ORGANISATION = process.env["VAULTWARDEN_ORGANIZATION_ID"] ?? "";

function echanger(secret: string): Promise<Response> {
  return fetch(`${BASE}/identity/connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      scope: "api",
      client_id: IDENTIFIANT,
      client_secret: secret,
      device_identifier: "5b0f6f0a-6c1d-4f6e-9a47-acc0a17e0001",
      device_name: "account-manager",
      device_type: "21",
    }),
  });
}

async function lire(chemin: string): Promise<Response> {
  const echange = await echanger(SECRET);
  expect(echange.ok, `l'échange de la clé a répondu ${echange.status}`).toBe(true);
  const { access_token: porteur } = (await echange.json()) as { access_token?: unknown };
  expect(typeof porteur).toBe("string");

  return fetch(`${BASE}/api/organizations/${ORGANISATION}${chemin}`, {
    headers: { authorization: `Bearer ${String(porteur)}`, accept: "application/json" },
  });
}

async function listeDe(chemin: string): Promise<Record<string, unknown>[]> {
  const reponse = await lire(chemin);
  expect(reponse.ok, `l'API a répondu ${reponse.status}`).toBe(true);
  const corps = (await reponse.json()) as { data?: unknown; continuationToken?: unknown };
  expect(Array.isArray(corps.data)).toBe(true);
  // Une suite annoncée voudrait dire que la liste se pagine, ce que le connecteur ne lit pas.
  expect(corps.continuationToken ?? null).toBeNull();
  return corps.data as Record<string, unknown>[];
}

// S'ignore proprement sans clé, de sorte que `pnpm test` reste exécutable sans secret.
describe.skipIf(!BASE || !IDENTIFIANT || !SECRET || !ORGANISATION)(
  "la forme des réponses de Vaultwarden n'a pas changé",
  () => {
    it("rend les membres de l'organisation avec leur type et leur statut, dont un propriétaire", async () => {
      const membres = await listeDe("/users");

      for (const membre of membres) {
        expect(typeof membre["userId"]).toBe("string");
        expect(typeof membre["email"]).toBe("string");
        expect([0, 1, 2, 3, 4]).toContain(membre["type"]);
        expect([-1, 0, 1, 2]).toContain(membre["status"]);
        expect(typeof membre["twoFactorEnabled"]).toBe("boolean");
      }
      expect(membres.some((membre) => membre["type"] === 0)).toBe(true);
    });

    it("refuse un secret inconnu au lieu de rendre un porteur", async () => {
      const reponse = await echanger("secret-inconnu");

      expect(reponse.ok).toBe(false);
    });
  },
);
