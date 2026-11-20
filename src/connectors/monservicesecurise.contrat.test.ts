import { describe, expect, it } from "vitest";

/**
 * L'API publique de MonServiceSécurisé publie un schéma OpenAPI, mais elle est jeune et
 * rien n'annonce ses évolutions. Ce test est l'endroit où un changement de forme se
 * verrait avant que la collecte ne range les services sous de mauvais noms, ou ne les
 * écarte tous.
 *
 * Il lit `process.env` et jamais `env` : passer par le schéma exigerait une base de
 * données pour vérifier la forme d'une réponse distante.
 */
const CLE = process.env["MSS_API_KEY"];

const HOTE = "https://api.monservicesecurise.cyber.gouv.fr";

// S'ignore proprement sans clé, de sorte que `pnpm test` reste exécutable sans secret.
describe.skipIf(!CLE)("la forme de la réponse de MonServiceSécurisé n'a pas changé", () => {
  it("rend une liste de services identifiés et nommés", async () => {
    const reponse = await fetch(`${HOTE}/v1/services`, {
      headers: { authorization: `Bearer ${CLE}`, accept: "application/json" },
    });

    expect(reponse.ok, `l'API a répondu ${reponse.status}`).toBe(true);
    const corps = (await reponse.json()) as { donnees?: unknown };
    expect(Array.isArray(corps.donnees)).toBe(true);

    const services = corps.donnees as Record<string, unknown>[];
    // La clé du référent voit tous les services de l'ADEME : une liste vide serait exacte
    // dans sa forme et vide de sens.
    expect(services.length).toBeGreaterThan(0);

    for (const service of services) {
      // Sans ces deux champs, un service ne fait pas une ressource : leur disparition
      // ferait écarter tous les services.
      expect(typeof service["id"]).toBe("string");
      expect(service["id"]).not.toBe("");
      expect(typeof service["nom"]).toBe("string");
      expect(service["nom"]).not.toBe("");

      // La liste des contributeurs, si elle apparaît, est ce qui permettra de retirer
      // `accesNonLus` du contrat et de collecter les accès : ce test le signalera.
      expect(service["contributeurs"], "l'API expose désormais les contributeurs").toBeUndefined();
    }
  });

  it("refuse une clé qui n'est pas la bonne, sans rendre de liste", async () => {
    const reponse = await fetch(`${HOTE}/v1/services`, {
      headers: { authorization: "Bearer mss_live_volontairement-fausse" },
    });

    expect(reponse.status).toBe(401);
    expect(await reponse.json()).toEqual({ erreur: expect.any(String) });
  });
});
