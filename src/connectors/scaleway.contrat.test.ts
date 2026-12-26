import { describe, expect, it } from "vitest";

/**
 * L'IAM de Scaleway porte encore `v1alpha1` dans ses chemins, et le SDK marque déjà certains
 * champs obsolètes. Ce test est l'endroit où un changement de forme se verrait avant que la
 * collecte n'écarte les comptes, ou ne perde leurs verrous en silence.
 *
 * Il lit `process.env` et jamais `env` : passer par le schéma exigerait une base de
 * données pour vérifier la forme d'une réponse distante.
 */
const CLE = process.env["SCALEWAY_API_SECRET_KEY"] ?? "";
const ORGANISATION = process.env["SCALEWAY_ORGANIZATION_ID"] ?? "";

const HOTE = "https://api.scaleway.com";

function lire(
  liste: "users" | "groups" | "applications" | "api-keys",
  cle: string,
): Promise<Response> {
  const url = new URL(`/iam/v1alpha1/${liste}`, HOTE);
  url.searchParams.set("organization_id", ORGANISATION);
  url.searchParams.set("page", "1");
  url.searchParams.set("page_size", "100");
  return fetch(url, { headers: { "x-auth-token": cle, accept: "application/json" } });
}

// S'ignore proprement sans clé, de sorte que `pnpm test` reste exécutable sans secret.
describe.skipIf(!CLE || !ORGANISATION)(
  "la forme des réponses de l'IAM Scaleway n'a pas changé",
  () => {
    it("rend les comptes avec leur type et leur verrou, et au moins un propriétaire", async () => {
      const reponse = await lire("users", CLE);

      expect(reponse.ok, `l'API a répondu ${reponse.status}`).toBe(true);
      const corps = (await reponse.json()) as { users?: unknown; total_count?: unknown };
      expect(Array.isArray(corps.users)).toBe(true);
      // Sans total annoncé, rien ne distingue une liste complète d'une liste tronquée.
      expect(typeof corps.total_count).toBe("number");

      const comptes = corps.users as Record<string, unknown>[];
      for (const compte of comptes) {
        expect(typeof compte["id"]).toBe("string");
        expect(typeof compte["email"]).toBe("string");
        expect(["owner", "member"]).toContain(compte["type"]);
        expect(typeof compte["locked"]).toBe("boolean");
      }
      expect(comptes.some((compte) => compte["type"] === "owner")).toBe(true);
    });

    it("rend les groupes avec leurs membres, et dit lesquels Scaleway gère", async () => {
      const reponse = await lire("groups", CLE);

      expect(reponse.ok, `l'API a répondu ${reponse.status}`).toBe(true);
      const corps = (await reponse.json()) as { groups?: unknown; total_count?: unknown };
      expect(Array.isArray(corps.groups)).toBe(true);
      expect(typeof corps.total_count).toBe("number");

      for (const groupe of corps.groups as Record<string, unknown>[]) {
        expect(typeof groupe["id"]).toBe("string");
        expect(typeof groupe["name"]).toBe("string");
        expect(Array.isArray(groupe["user_ids"])).toBe(true);
        expect(Array.isArray(groupe["application_ids"])).toBe(true);
        expect(typeof groupe["managed"]).toBe("boolean");
      }
    });

    it("rend les applications avec leurs tags et leur date de création", async () => {
      const reponse = await lire("applications", CLE);

      expect(reponse.ok, `l'API a répondu ${reponse.status}`).toBe(true);
      const corps = (await reponse.json()) as { applications?: unknown; total_count?: unknown };
      expect(Array.isArray(corps.applications)).toBe(true);
      expect(typeof corps.total_count).toBe("number");

      // La clé qui lit appartient à une application : aucune des deux listes n'est vide.
      expect((corps.applications as unknown[]).length).toBeGreaterThan(0);
      for (const application of corps.applications as Record<string, unknown>[]) {
        expect(typeof application["id"]).toBe("string");
        expect(typeof application["name"]).toBe("string");
        expect(typeof application["created_at"]).toBe("string");
        expect(Array.isArray(application["tags"])).toBe(true);
        expect(typeof application["managed"]).toBe("boolean");
      }
    });

    it("rend les clés d'API avec un seul porteur, leur expiration, et sans leur secret", async () => {
      const reponse = await lire("api-keys", CLE);

      expect(reponse.ok, `l'API a répondu ${reponse.status}`).toBe(true);
      const corps = (await reponse.json()) as { api_keys?: unknown; total_count?: unknown };
      expect(Array.isArray(corps.api_keys)).toBe(true);
      expect(typeof corps.total_count).toBe("number");

      expect((corps.api_keys as unknown[]).length).toBeGreaterThan(0);
      for (const cle of corps.api_keys as Record<string, unknown>[]) {
        expect(Boolean(cle["user_id"])).not.toBe(Boolean(cle["application_id"]));
        expect("expires_at" in cle).toBe(true);
        // Un booléen, pour qu'un échec n'imprime pas le secret.
        expect(Boolean(cle["secret_key"])).toBe(false);
      }
    });

    it("rend les créations d'applications au journal, avec leur auteur", async () => {
      let creations = 0;
      for (const region of ["fr-par", "nl-ams"]) {
        const url = new URL(`/audit-trail/v1alpha1/regions/${region}/events`, HOTE);
        url.searchParams.set("organization_id", ORGANISATION);
        url.searchParams.set("method_name", "CreateApplication");
        // La borne que la collecte demande : un refus ici la rendrait partielle chaque nuit.
        url.searchParams.set("recorded_after", "2024-01-01T00:00:00Z");
        url.searchParams.set("page_size", "100");
        const reponse = await fetch(url, {
          headers: { "x-auth-token": CLE, accept: "application/json" },
        });

        expect(reponse.ok, `${region} a répondu ${reponse.status}`).toBe(true);
        const corps = (await reponse.json()) as { events?: unknown; next_page_token?: unknown };
        expect(Array.isArray(corps.events)).toBe(true);
        expect("next_page_token" in corps).toBe(true);

        // Des booléens, pour qu'un échec n'imprime ni adresse IP ni corps de requête.
        for (const evenement of corps.events as Record<string, unknown>[]) {
          expect(typeof evenement["status_code"]).toBe("number");
          expect(evenement["method_name"] === "CreateApplication").toBe(true);
          if ((evenement["status_code"] as number) >= 400) {
            continue;
          }
          const auteur = evenement["principal"] as { id?: unknown } | null | undefined;
          const ressources = evenement["resources"] as { id?: unknown }[] | null | undefined;
          expect(typeof auteur?.id === "string").toBe(true);
          expect(typeof ressources?.[0]?.id === "string").toBe(true);
          creations += 1;
        }
      }
      expect(creations).toBeGreaterThan(0);
    });

    it("refuse une clé qui n'est pas la bonne, sans rendre de liste", async () => {
      const reponse = await lire("users", "00000000-0000-4000-8000-000000000000");

      expect([401, 403]).toContain(reponse.status);
      const corps = (await reponse.json().catch(() => null)) as { users?: unknown } | null;
      expect(corps?.users).toBeUndefined();
    });
  },
);
