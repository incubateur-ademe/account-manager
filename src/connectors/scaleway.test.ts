import { afterEach, describe, expect, it, vi } from "vitest";

import { lisLesComptes } from "@/connectors";
import { rapprocher } from "@/core/rapprochement";

import {
  avecReprise,
  CONTRAT_SCALEWAY,
  collecter,
  ErreurDeLecture,
  interroger,
  type LecteurDuJournal,
  type LecteurScaleway,
  type ListeScaleway,
  scaleway,
} from "./scaleway";

const ORGANISATION = "7d1f0e52-3c2b-4f1a-9a6e-0b5c4d3e2f10";

const PROPRIETAIRE = {
  id: "u-proprietaire",
  email: "incubateur@exemple.gouv.fr",
  username: "incubateur",
  type: "owner",
  mfa: true,
  locked: false,
};
const CAMILLE = {
  id: "u-camille",
  email: "camille.rivet@beta.gouv.fr",
  username: "camille",
  type: "member",
  mfa: true,
  locked: false,
};
const DOMINIQUE = {
  id: "u-dominique",
  email: "dominique.martin@beta.gouv.fr",
  username: "dominique",
  type: "member",
  mfa: false,
  locked: true,
};
const SACHA = {
  id: "u-sacha",
  email: "sacha@exemple.org",
  username: "sacha",
  type: "member",
  mfa: true,
  locked: false,
};

const NGC_ADMIN = {
  id: "g-ngc-admin",
  name: "ngc-admin",
  user_ids: [CAMILLE.id, DOMINIQUE.id],
  application_ids: [],
  managed: false,
};
const IAM_MANAGERS = {
  id: "g-iam",
  name: "IAM Managers",
  user_ids: [DOMINIQUE.id],
  application_ids: [],
  managed: false,
};
const NGC_APP = {
  id: "g-ngc-app",
  name: "ngc-app",
  user_ids: [],
  application_ids: ["a-cms"],
  managed: false,
};
const TOUS = { id: "g-tous", name: "All Users", user_ids: [], application_ids: [], managed: true };

const comptes = (users: readonly unknown[], total = users.length) => ({
  users,
  total_count: total,
});
const groupes = (liste: readonly unknown[], total = liste.length) => ({
  groups: liste,
  total_count: total,
});

const applications = (liste: readonly unknown[], total = liste.length) => ({
  applications: liste,
  total_count: total,
});
const cles = (liste: readonly unknown[], total = liste.length) => ({
  api_keys: liste,
  total_count: total,
});

const CMS = {
  id: "a-cms",
  name: "NGC CMS",
  created_at: "2025-03-14T09:30:00Z",
  tags: ["startup=nosgestesclimat", "environnement=production"],
  managed: false,
};

type Reponse = unknown;
type Reponses = Pick<Record<ListeScaleway, readonly Reponse[]>, "users" | "groups"> &
  Partial<Record<ListeScaleway, readonly Reponse[]>>;

/** Un lecteur qui rend, liste par liste et appel après appel, ce qu'on lui a confié. */
function lecteur(confiees: Reponses): LecteurScaleway & {
  appels: string[];
} {
  const reponses = { applications: [applications([])], "api-keys": [cles([])], ...confiees };
  const rangs: Record<ListeScaleway, number> = {
    users: 0,
    groups: 0,
    applications: 0,
    "api-keys": 0,
  };
  const lire = Object.assign(
    (liste: ListeScaleway, page: number) => {
      lire.appels.push(`${liste}:${page}`);
      const suite = reponses[liste];
      const reponse = suite[Math.min(rangs[liste], suite.length - 1)];
      rangs[liste] += 1;
      return reponse instanceof Error ? Promise.reject(reponse) : Promise.resolve(reponse);
    },
    { appels: [] as string[] },
  );
  return lire;
}

/** Un événement tel que l'API le rend, avec ce que la collecte ne doit jamais garder. */
const creation = (principal: string, application: string, status = 200) => ({
  id: `e-${application}-${status}`,
  recorded_at: "2026-10-05T08:00:00Z",
  method_name: "CreateApplication",
  principal: { id: principal },
  resources: [{ id: application, type: "iam_application", name: "au journal" }],
  source_ip: "203.0.113.7",
  user_agent: "agent-fictif",
  request_body: { description: "corps-fictif" },
  status_code: status,
});
const evenements = (events: readonly unknown[], suite: string | null = null) => ({
  events,
  next_page_token: suite,
});

/** Un journal dont chaque clé est « région » ou « région:jeton ». Ce qui manque se rend vide. */
function journal(pages: Record<string, Reponse> = {}): LecteurDuJournal & { appels: string[] } {
  const lire = Object.assign(
    (region: string, jeton: string | undefined) => {
      const cle = jeton ? `${region}:${jeton}` : region;
      lire.appels.push(cle);
      const page = pages[cle] ?? evenements([]);
      return page instanceof Error ? Promise.reject(page) : Promise.resolve(page);
    },
    { appels: [] as string[] },
  );
  return lire;
}

describe("la collecte de Scaleway", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("relève chaque compte de l'organisation et chacune de ses appartenances à un groupe", async () => {
    // Given un propriétaire, un membre dans un groupe de startup, un membre verrouillé dans
    // deux groupes, un membre sans groupe, un groupe géré par Scaleway et un groupe vide
    const lire = lecteur({
      users: [comptes([PROPRIETAIRE, CAMILLE, DOMINIQUE, SACHA])],
      groups: [groupes([NGC_ADMIN, TOUS, IAM_MANAGERS, { ...NGC_APP, application_ids: [] }])],
    });

    // When on collecte
    const resultat = await collecter(lire, journal(), ORGANISATION);

    // Then chaque compte est relevé avec son adresse, et seul le compte verrouillé le dit
    expect(resultat.status).toBe("ok");
    if (resultat.status !== "ok") {
      return;
    }
    expect(resultat.itemsSeen).toBe(4);
    expect(resultat.identities).toEqual([
      {
        externalId: PROPRIETAIRE.id,
        idKind: "opaque",
        handle: PROPRIETAIRE.email,
        emails: [PROPRIETAIRE.email],
      },
      { externalId: CAMILLE.id, idKind: "opaque", handle: CAMILLE.email, emails: [CAMILLE.email] },
      {
        externalId: DOMINIQUE.id,
        idKind: "opaque",
        handle: DOMINIQUE.email,
        emails: [DOMINIQUE.email],
        details: [{ label: "État du compte", value: "verrouillé" }],
      },
      { externalId: SACHA.id, idKind: "opaque", handle: SACHA.email, emails: [SACHA.email] },
    ]);

    // Then l'organisation et les groupes que Scaleway ne gère pas sont des ressources, y
    // compris celui qui est vide
    expect(resultat.resources).toEqual([
      {
        externalId: ORGANISATION,
        label: "Organisation Scaleway",
        url: "https://console.scaleway.com/iam/users",
      },
      { externalId: NGC_ADMIN.id, label: "Groupe ngc-admin" },
      { externalId: IAM_MANAGERS.id, label: "Groupe IAM Managers" },
      { externalId: NGC_APP.id, label: "Groupe ngc-app" },
    ]);

    // Then chaque compte a accès à l'organisation sous son type, et chaque appartenance est
    // un accès au groupe. Le membre sans groupe garde son accès à l'organisation.
    expect(resultat.grants).toEqual([
      { identityExternalId: PROPRIETAIRE.id, resourceExternalId: ORGANISATION, role: "owner" },
      { identityExternalId: CAMILLE.id, resourceExternalId: ORGANISATION, role: "member" },
      { identityExternalId: DOMINIQUE.id, resourceExternalId: ORGANISATION, role: "member" },
      { identityExternalId: SACHA.id, resourceExternalId: ORGANISATION, role: "member" },
      { identityExternalId: CAMILLE.id, resourceExternalId: NGC_ADMIN.id, role: "member" },
      { identityExternalId: DOMINIQUE.id, resourceExternalId: NGC_ADMIN.id, role: "member" },
      { identityExternalId: DOMINIQUE.id, resourceExternalId: IAM_MANAGERS.id, role: "member" },
    ]);

    // Then le contrat lit sur la clé d'une application, retire à la main, et nomme ses rôles
    expect(Object.keys(CONTRAT_SCALEWAY.capabilities)).toEqual(["list", "revoke"]);
    expect(CONTRAT_SCALEWAY.credentials.map(({ nominative }) => nominative)).toEqual([false]);
    expect(CONTRAT_SCALEWAY.libelleDuRole?.("owner")).toBe("Propriétaire");
    expect(CONTRAT_SCALEWAY.libelleDuRole?.("member")).toBe("Membre");
    expect(CONTRAT_SCALEWAY.libelleDuRole?.("application")).toBe("Application");
    expect(lisLesComptes("scaleway")).toBe(true);
  });

  it("relève les applications IAM avec leur startup, leurs clés et leurs groupes", async () => {
    // Given une application taguée dans un groupe, une application nommée comme l'adresse d'une
    // personne et sans clé, une application gérée par Scaleway, et des clés dont une d'un membre
    const homonyme = { ...CMS, id: "a-homonyme", name: CAMILLE.email, created_at: null, tags: [] };
    const geree = {
      ...CMS,
      id: "a-geree",
      name: "Edge",
      created_at: "hier",
      tags: [],
      managed: true,
    };
    const cle = { access_key: "SCWFICTIVE", secret_key: null, user_id: null, expires_at: null };
    const lire = lecteur({
      users: [comptes([PROPRIETAIRE, CAMILLE])],
      groups: [groupes([NGC_APP])],
      applications: [applications([CMS, homonyme], 3), applications([geree], 3)],
      "api-keys": [
        cles([
          { ...cle, application_id: CMS.id },
          { ...cle, application_id: CMS.id, expires_at: "2027-01-01T00:00:00Z" },
          { ...cle, application_id: geree.id, expires_at: "2027-01-01T00:00:00Z" },
          { ...cle, application_id: null, user_id: CAMILLE.id },
        ]),
      ],
    });

    // When on collecte
    const resultat = await collecter(lire, journal(), ORGANISATION);

    // Then les quatre listes sont lues, chacune jusqu'à son total
    expect(lire.appels).toEqual([
      "users:1",
      "groups:1",
      "applications:1",
      "applications:2",
      "api-keys:1",
    ]);
    expect(resultat.status).toBe("ok");
    if (resultat.status !== "ok") {
      return;
    }

    // Then le détail des clés ne s'affiche sur un compte que s'il en a, et une application sans
    // clé le dit. Une date de création illisible ne coûte pas la collecte.
    expect(resultat.identities.map(({ handle, details }) => [handle, details])).toEqual([
      [PROPRIETAIRE.email, undefined],
      [
        CAMILLE.email,
        [
          { label: "Clés d'API", value: "1" },
          { label: "Clés d'API sans date d'expiration", value: "1" },
        ],
      ],
      [
        "application NGC CMS",
        [
          { label: "Startup", value: "nosgestesclimat" },
          { label: "Création", value: "14 mars 2025" },
          { label: "Créée par", value: "inconnu" },
          { label: "Clés d'API", value: "2" },
          { label: "Clés d'API sans date d'expiration", value: "1" },
        ],
      ],
      [
        `application ${CAMILLE.email}`,
        [
          { label: "Créée par", value: "inconnu" },
          { label: "Clés d'API", value: "0" },
        ],
      ],
      [
        "application Edge",
        [
          { label: "Créée par", value: "inconnu" },
          { label: "Clés d'API", value: "1" },
          { label: "Gestion", value: "par Scaleway" },
        ],
      ],
    ]);

    // Then aucun identifiant de clé ne sort du connecteur
    expect(JSON.stringify(resultat)).not.toContain("SCWFICTIVE");

    // Then l'application a accès à l'organisation et à son groupe
    expect(
      resultat.grants.filter(({ identityExternalId }) => identityExternalId === CMS.id),
    ).toEqual([
      { identityExternalId: CMS.id, resourceExternalId: ORGANISATION, role: "application" },
      { identityExternalId: CMS.id, resourceExternalId: NGC_APP.id, role: "member" },
    ]);

    // Then l'homonyme ne se rattache pas à la personne, dont le compte se rattache, lui
    const personne = {
      id: "p-camille",
      username: "camille.rivet",
      githubLogin: null,
      primaryEmail: CAMILLE.email,
      communicationEmail: null,
      source: "BETA",
    } as const;
    const rattachements = resultat.identities.map((identite) =>
      rapprocher({ provider: "scaleway", ...identite }, [personne], []),
    );
    expect(rattachements.map(({ personId }) => personId)).toEqual([
      null,
      personne.id,
      null,
      null,
      null,
    ]);
  });

  it("garde les comptes quand les applications ou leurs clés ne se lisent pas", async () => {
    const refus = new ErreurDeLecture("403 insufficient permissions", 403);

    // Given des applications refusées, alors qu'un groupe en cite une
    const sansApplications = await collecter(
      lecteur({
        users: [comptes([CAMILLE])],
        groups: [groupes([NGC_APP])],
        applications: [refus],
      }),
      journal(),
      ORGANISATION,
    );

    // Then le passage est partiel pour cette seule raison, et le compte reste relevé
    expect(sansApplications.status).toBe("partial");
    expect(sansApplications.status === "partial" && sansApplications.errors).toEqual([
      { scope: "applications", message: "403 insufficient permissions" },
    ]);
    expect(sansApplications.status === "partial" && sansApplications.itemsSeen).toBe(1);

    // Given des clés refusées
    const sansCles = await collecter(
      lecteur({
        users: [comptes([CAMILLE])],
        groups: [groupes([NGC_APP])],
        applications: [applications([CMS])],
        "api-keys": [refus],
      }),
      journal(),
      ORGANISATION,
    );

    // Then l'application est relevée sans compte de clés, plutôt qu'avec zéro
    expect(sansCles.status === "partial" && sansCles.errors).toEqual([
      { scope: "clés d'API", message: "403 insufficient permissions" },
    ]);
    expect(sansCles.status === "partial" && sansCles.identities[1]?.details).toEqual([
      { label: "Startup", value: "nosgestesclimat" },
      { label: "Création", value: "14 mars 2025" },
      { label: "Créée par", value: "inconnu" },
    ]);

    // Given une application rendue deux fois, un groupe qui en cite une inconnue, une clé sans
    // porteur, et des clés qui ne portent plus leur date d'expiration
    const abimee = await collecter(
      lecteur({
        users: [comptes([CAMILLE])],
        groups: [groupes([{ ...NGC_APP, application_ids: [CMS.id, "a-inconnue"] }])],
        applications: [applications([CMS, CMS])],
        "api-keys": [cles([{ application_id: CMS.id }, { application_id: null }])],
      }),
      journal(),
      ORGANISATION,
    );
    expect(abimee.status).toBe("partial");
    expect(
      abimee.status === "partial" && abimee.errors.map(({ scope, itemRef }) => [scope, itemRef]),
    ).toEqual([
      ["clés d'API", undefined],
      ["applications", CMS.id],
      ["clés d'API", undefined],
      ["groupes", NGC_APP.id],
    ]);

    // Given des groupes qui ne disent plus leurs applications
    const { application_ids: _, ...muet } = NGC_APP;
    const sansCitation = await collecter(
      lecteur({ users: [comptes([CAMILLE])], groups: [groupes([muet])] }),
      journal(),
      ORGANISATION,
    );
    expect(sansCitation.status === "partial" && sansCitation.errors).toEqual([
      { scope: "groupes", message: expect.stringContaining("ne porte application_ids") },
    ]);
  });

  it("nomme le créateur de chaque application d'après le journal, sans rien rattacher", async () => {
    // Given cinq applications, et un journal réparti sur deux pages et deux régions : une créée
    // par une personne, une par une application, une par un compte supprimé, une sans trace, et
    // une dont seule une tentative refusée est tracée
    const nommee = (id: string) => ({ ...CMS, id, name: id, created_at: null, tags: [] });
    const liste = [CMS, ...["a-fille", "a-orpheline", "a-ancienne", "a-refusee"].map(nommee)];
    const lu = journal({
      "fr-par": evenements([creation(CAMILLE.id, CMS.id)], "suite"),
      "fr-par:suite": evenements([
        creation(CMS.id, "a-fille"),
        creation(CAMILLE.id, "a-refusee", 403),
        { status_code: 403, principal: null, resources: [] },
        { status_code: 403, principal: { id: "" }, resources: [{ id: "" }] },
      ]),
      "nl-ams": evenements([
        creation("u-parti", "a-orpheline"),
        creation(CAMILLE.id, "a-hors-liste"),
      ]),
    });
    const listes = {
      users: [comptes([CAMILLE])],
      groups: [groupes([])],
      applications: [applications(liste)],
    };
    const createurs = (resultat: Awaited<ReturnType<typeof collecter>>) =>
      resultat.status === "failed"
        ? []
        : resultat.identities
            .slice(1)
            .map(({ details }) => details?.find(({ label }) => label === "Créée par")?.value);

    // When on collecte
    const resultat = await collecter(lecteur(listes), lu, ORGANISATION);

    // Then le journal est lu jusqu'au bout dans les deux régions, et une création refusée
    // n'attribue rien
    expect(resultat.status).toBe("ok");
    expect(lu.appels).toEqual(["fr-par", "fr-par:suite", "nl-ams"]);
    expect(createurs(resultat)).toEqual([
      CAMILLE.email,
      "application NGC CMS",
      "compte non retrouvé (u-parti)",
      "inconnu",
      "inconnu",
    ]);

    // Then une création absente de la liste n'ajoute aucune identité, le créateur n'entre pas
    // dans les adresses qui rattachent, et rien d'autre de l'événement ne sort
    expect(resultat.status === "ok" && resultat.identities.length).toBe(1 + liste.length);
    expect(resultat.status === "ok" && resultat.identities[1]?.emails).toBeUndefined();
    expect(JSON.stringify(resultat)).not.toMatch(/203\.0\.113\.7|agent-fictif|corps-fictif/);

    // Given une région refusée
    const refus = new ErreurDeLecture("403 insufficient permissions", 403);
    const partielle = await collecter(
      lecteur(listes),
      journal({ "fr-par": evenements([creation(CAMILLE.id, CMS.id)]), "nl-ams": refus }),
      ORGANISATION,
    );

    // Then le passage est partiel, le créateur lu reste, et personne n'est dit inconnu
    expect(partielle.status === "partial" && partielle.errors).toEqual([
      { scope: "journal d'audit", message: "nl-ams : 403 insufficient permissions" },
    ]);
    expect(createurs(partielle)).toEqual([
      CAMILLE.email,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);

    // Given une création sans auteur, une page sans liste, puis un jeton qui se répète sans fin
    const sansAuteur = { ...creation(CAMILLE.id, CMS.id), principal: null };
    const abimee = await collecter(
      lecteur(listes),
      journal({ "fr-par": evenements([sansAuteur]), "nl-ams": { total: 0 } }),
      ORGANISATION,
    );
    expect(abimee.status === "partial" && abimee.errors.map((erreur) => erreur.message)).toEqual([
      expect.stringContaining("fr-par : création : élément 0 illisible"),
      "nl-ams : réponse illisible, sans liste d'événements",
    ]);

    // Given un corps invalide qui porte une adresse IP : l'erreur ne le cite pas
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response('{"events":[{"source_ip":x"203.0.113.7"}]}')),
    );
    await expect(interroger(new URL("https://api.test/"), "factice")).rejects.toThrow(
      /^réponse illisible, JSON invalide$/,
    );

    const boucle = journal({
      "fr-par": evenements([], "encore"),
      "fr-par:encore": evenements([], "encore"),
    });
    const sansFin = await collecter(lecteur(listes), boucle, ORGANISATION);
    expect(sansFin.status === "partial" && sansFin.errors).toEqual([
      { scope: "journal d'audit", message: "fr-par : 100 pages lues sans atteindre la fin" },
    ]);
    expect(boucle.appels).toHaveLength(101);

    // Given aucune application : le journal n'est pas interrogé
    const inutile = journal({ "fr-par": refus });
    const sansApplication = await collecter(
      lecteur({ ...listes, applications: [applications([])] }),
      inutile,
      ORGANISATION,
    );
    expect(sansApplication.status).toBe("ok");
    expect(inutile.appels).toEqual([]);
  });

  it("ne passe jamais pour complète une liste qui ne retrouve pas son total annoncé", async () => {
    // Given trois comptes annoncés, dont la seconde page revient vide après deux
    const tronquee = lecteur({
      users: [comptes([PROPRIETAIRE, CAMILLE], 3), comptes([], 3)],
      groups: [groupes([NGC_ADMIN])],
    });

    // When on collecte
    const resultat = await collecter(tronquee, journal(), ORGANISATION);

    // Then la collecte se dit partielle, garde ce qu'elle a lu, et dit ce qui manque
    expect(tronquee.appels).toEqual([
      "users:1",
      "users:2",
      "groups:1",
      "applications:1",
      "api-keys:1",
    ]);
    expect(resultat.status).toBe("partial");
    if (resultat.status !== "partial") {
      return;
    }
    expect(resultat.identities.map(({ externalId }) => externalId)).toEqual([
      PROPRIETAIRE.id,
      CAMILLE.id,
    ]);
    // Le membre verrouillé de ngc-admin n'a pas été lu : son appartenance ne s'invente pas
    expect(resultat.errors).toEqual([
      { scope: "comptes", message: "2 lus pour 3 annoncés, la lecture n'est pas complète" },
      {
        scope: "groupes",
        itemRef: NGC_ADMIN.id,
        message: "le groupe ngc-admin cite un compte absent de la liste des comptes",
      },
    ]);

    // Given des groupes rendus au-delà de leur total annoncé
    const debordee = await collecter(
      lecteur({
        users: [comptes([PROPRIETAIRE])],
        groups: [
          groupes(
            [NGC_ADMIN, IAM_MANAGERS].map((g) => ({ ...g, user_ids: [] })),
            1,
          ),
        ],
      }),
      journal(),
      ORGANISATION,
    );

    // Then l'écart se signale aussi, dans l'autre sens
    expect(debordee.status === "partial" && debordee.errors).toEqual([
      { scope: "groupes", message: "2 lus pour 1 annoncés, la lecture n'est pas complète" },
    ]);
  });

  it("ne lit jamais un refus comme une organisation vide", async () => {
    // Given des comptes refusés : la collecte échoue, et dit pourquoi
    const refusee = await collecter(
      lecteur({
        users: [new ErreurDeLecture("403 insufficient permissions", 403)],
        groups: [groupes([])],
      }),
      journal(),
      ORGANISATION,
    );
    expect(refusee).toEqual({
      status: "failed",
      errors: [{ scope: "comptes", message: "403 insufficient permissions" }],
    });

    // Given des comptes lus et des groupes refusés : les accès à l'organisation restent
    // relevés, et le passage se dit partiel pour que les appartenances gardent leur état
    const sansGroupes = await collecter(
      lecteur({
        users: [comptes([PROPRIETAIRE, CAMILLE])],
        groups: [new ErreurDeLecture("403 insufficient permissions", 403)],
      }),
      journal(),
      ORGANISATION,
    );
    expect(sansGroupes.status).toBe("partial");
    if (sansGroupes.status !== "partial") {
      return;
    }
    expect(sansGroupes.resources.map(({ externalId }) => externalId)).toEqual([ORGANISATION]);
    expect(sansGroupes.grants.map(({ role }) => role)).toEqual(["owner", "member"]);
    expect(sansGroupes.errors).toEqual([
      { scope: "groupes", message: "403 insufficient permissions" },
    ]);

    // Given une liste de comptes vide : une organisation a toujours son propriétaire
    const vide = await collecter(
      lecteur({ users: [comptes([])], groups: [groupes([])] }),
      journal(),
      ORGANISATION,
    );
    expect(vide.status).toBe("partial");

    // Given une réponse sans total annoncé : rien n'est écrit
    const illisible = await collecter(
      lecteur({ users: [{ users: [PROPRIETAIRE] }], groups: [groupes([])] }),
      journal(),
      ORGANISATION,
    );
    expect(illisible.status).toBe("failed");

    // Then sans clé, la sonde dit ce qui manque, et la lecture n'est pas tentée
    const [sonde] = await scaleway.probe();
    expect(sonde?.available).toBe(false);
    expect(sonde?.unavailableReason).toBe(
      "SCALEWAY_API_SECRET_KEY et SCALEWAY_ORGANIZATION_ID absentes de l'environnement",
    );
    expect((await scaleway.list?.(undefined as never))?.status).toBe("failed");
  });

  it("signale une incohérence sans perdre ce qui reste lisible", async () => {
    // Given un compte rendu deux fois, un compte sans adresse, et un groupe qui cite un
    // compte que la liste ne rend pas
    const abimee = await collecter(
      lecteur({
        users: [comptes([PROPRIETAIRE, CAMILLE, CAMILLE, { ...SACHA, email: "" }])],
        groups: [groupes([{ ...NGC_ADMIN, user_ids: [CAMILLE.id, "u-inconnu"] }])],
      }),
      journal(),
      ORGANISATION,
    );

    // Then les autres restent lus, et chaque écart est une erreur unitaire
    expect(abimee.status).toBe("partial");
    if (abimee.status !== "partial") {
      return;
    }
    expect(abimee.identities.map(({ externalId }) => externalId)).toEqual([
      PROPRIETAIRE.id,
      CAMILLE.id,
    ]);
    expect(abimee.grants).toContainEqual({
      identityExternalId: CAMILLE.id,
      resourceExternalId: NGC_ADMIN.id,
      role: "member",
    });
    expect(abimee.errors.map(({ scope, itemRef }) => [scope, itemRef])).toEqual([
      ["comptes", undefined],
      ["comptes", CAMILLE.id],
      ["groupes", NGC_ADMIN.id],
    ]);

    // Given des comptes dont aucun ne porte plus `locked` : chacun reste lu, mais tous les
    // verrous disparaîtraient en silence
    const sansVerrou = await collecter(
      lecteur({
        users: [comptes([PROPRIETAIRE, DOMINIQUE].map(({ locked: _, ...compte }) => compte))],
        groups: [groupes([])],
      }),
      journal(),
      ORGANISATION,
    );

    // Then la collecte se dit partielle, et dit pourquoi
    expect(sansVerrou.status).toBe("partial");
    expect(sansVerrou.status === "partial" && sansVerrou.identities).toHaveLength(2);
    expect(sansVerrou.status === "partial" && sansVerrou.errors).toEqual([
      {
        scope: "comptes",
        message:
          "aucun des 2 comptes lus ne porte locked, la forme de la réponse a changé et les comptes verrouillés passeraient pour actifs",
      },
    ]);
  });

  it("reprend une seule fois une lecture passagère, et jamais un refus", async () => {
    const pauses: number[] = [];
    const pause = (ms: number) => {
      pauses.push(ms);
      return Promise.resolve();
    };

    // Given une panne du serveur, puis une réponse
    const panne = lecteur({
      users: [new ErreurDeLecture("503 service unavailable", 503), comptes([PROPRIETAIRE])],
      groups: [groupes([])],
    });

    // When on collecte avec reprise
    const apresPanne = await collecter(avecReprise(panne, pause), journal(), ORGANISATION);

    // Then la lecture attend, reprend la même page, et aboutit
    expect(apresPanne.status).toBe("ok");
    expect(panne.appels).toEqual([
      "users:1",
      "users:1",
      "groups:1",
      "applications:1",
      "api-keys:1",
    ]);
    expect(pauses).toEqual([2_000]);

    // Given un délai dépassé qui dure : une reprise, une seule, puis l'échec
    const delai = Object.assign(new Error("délai dépassé"), { name: "TimeoutError" });
    const lent = lecteur({ users: [delai], groups: [groupes([])] });
    expect((await collecter(avecReprise(lent, pause), journal(), ORGANISATION)).status).toBe(
      "failed",
    );
    expect(lent.appels).toEqual(["users:1", "users:1"]);

    // Given une clé refusée : elle se refuserait à l'identique, rien n'est repris
    const refus = lecteur({
      users: [new ErreurDeLecture("401 authentication is denied", 401)],
      groups: [groupes([])],
    });
    expect((await collecter(avecReprise(refus, pause), journal(), ORGANISATION)).status).toBe(
      "failed",
    );
    expect(refus.appels).toEqual(["users:1"]);
  });

  it("demande le retrait à la main au départ d'une personne", async () => {
    // Given le départ d'une personne relevée dans l'organisation et dans un groupe
    const acces = {
      systemKey: "scaleway",
      identityExternalId: CAMILLE.id,
      identityHandle: CAMILLE.email,
    };
    const depart = {
      kind: "revoke",
      subject: {
        kind: "person",
        username: "camille.rivet",
        acces: [
          { ...acces, resourceExternalId: ORGANISATION, role: "member" },
          { ...acces, resourceExternalId: NGC_ADMIN.id, role: "member" },
        ],
      },
    } as const;

    // When le connecteur planifie, sans aucune clé dans l'environnement
    const [etape, ...autres] = await scaleway.plan(depart, undefined as never);

    // Then une seule étape, manuelle, nomme le compte une fois et mène à la console
    expect(autres).toEqual([]);
    expect(etape).toMatchObject({
      systemKey: "scaleway",
      capability: "revoke",
      tier: "manual",
      label: "Retirer camille.rivet (compte camille.rivet@beta.gouv.fr) de l'organisation Scaleway",
      riskLevel: "high",
      idempotencyKey: "scaleway:revoke:camille.rivet",
      manual: {
        runbook: CONTRAT_SCALEWAY.runbook,
        deeplink: "https://console.scaleway.com/iam/users",
        doneWhen:
          "camille.rivet@beta.gouv.fr n'apparaît plus dans la liste des comptes de l'organisation.",
      },
    });

    // Then la marche à suivre prévient du propriétaire et de la clé de collecte
    expect(etape?.manual?.runbook).toContain("propriétaire de l'organisation");
    expect(etape?.manual?.runbook).toContain("Si la collecte utilise sa clé");

    // Then une arrivée ne reçoit aucune étape : ce connecteur ne sait rien donner
    expect(await scaleway.plan({ ...depart, kind: "grant" }, undefined as never)).toEqual([]);
  });

  it("sépare du compte les applications rattachées à la personne qui part", async () => {
    // Given une personne à qui un opérateur a rattaché son compte et une application, celle-ci
    // relevée dans l'organisation et dans un groupe
    const compte = {
      systemKey: "scaleway",
      identityExternalId: CAMILLE.id,
      identityHandle: CAMILLE.email,
      resourceExternalId: ORGANISATION,
      role: "member",
    };
    const application = {
      ...compte,
      identityExternalId: "app-camille",
      identityHandle: "application camille.rivet",
      role: "application",
    };
    const depart = (acces: readonly (typeof compte)[]) =>
      ({
        kind: "revoke",
        subject: { kind: "person", username: "camille.rivet", acces },
      }) as const;

    // When le connecteur planifie son départ
    const etapes = await scaleway.plan(
      depart([compte, application, { ...application, resourceExternalId: NGC_ADMIN.id }]),
      undefined as never,
    );

    // Then l'étape du compte ne nomme pas l'application, qui n'est jamais dans cette liste
    expect(etapes).toHaveLength(2);
    expect(etapes[0]?.manual?.doneWhen).toBe(
      "camille.rivet@beta.gouv.fr n'apparaît plus dans la liste des comptes de l'organisation.",
    );

    // Then l'application a sa propre étape, qui la nomme une fois et parle de ses clés
    expect(etapes[1]).toMatchObject({
      tier: "manual",
      action: "retirer-les-applications",
      label: "Traiter l'application Scaleway de camille.rivet (camille.rivet)",
      idempotencyKey: "scaleway:revoke-applications:camille.rivet",
      manual: {
        doneWhen:
          "Pour camille.rivet, l'application est supprimée ou ses clés d'API sont remplacées.",
      },
    });
    expect(etapes[1]?.manual?.runbook).toContain("onglet « Applications »");

    // Then une application seule n'éteint pas l'étape du compte, qu'aucun relevé ne nomme
    const seule = await scaleway.plan(depart([application]), undefined as never);
    expect(seule.map((etape) => etape.label)).toEqual([
      "Retirer camille.rivet de l'organisation Scaleway",
      "Traiter l'application Scaleway de camille.rivet (camille.rivet)",
    ]);
  });
});
