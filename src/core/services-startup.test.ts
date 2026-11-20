import { describe, expect, it } from "vitest";

import { NOMMAGE } from "@/lib/acces";

import {
  type AccesLu,
  assemblerLesServices,
  type RessourceLue,
  suggererRessources,
} from "./services-startup";

const AUJOURD_HUI = new Date("2026-11-20T10:00:00Z");
const RATTACHEMENT = new Date("2026-11-02T09:00:00Z");
const ARRIVEE = new Date("2026-03-01T02:00:00Z");
const PLUS_TARD = new Date("2026-11-15T02:00:00Z");

function ressource(
  id: string,
  provider: string,
  label: string,
  parentId: string | null = null,
): RessourceLue {
  return { id, provider, label, url: null, parentId };
}

type Personne = NonNullable<AccesLu["compte"]["personne"]>;

const LINA: Personne = {
  username: "lina.martin",
  fullname: "Lina Martin",
  startups: ["facili-tacct"],
  rattachementsManuels: [],
};
// Partie de l'équipe : l'espace-membre ne la range plus nulle part, et son rattachement
// manuel a été fermé.
const BASTIEN: Personne = {
  username: "bastien.roux",
  fullname: "Bastien Roux",
  startups: [],
  rattachementsManuels: [
    { startupGhid: "facili-tacct", until: new Date("2026-12-31"), endedAt: PLUS_TARD },
  ],
};
// Rattachée à la main jusqu'à la fin de l'année, sans mission connue de l'espace-membre.
const CAMILLE: Personne = {
  username: "camille.leroy",
  fullname: "Camille Leroy",
  startups: [],
  rattachementsManuels: [
    { startupGhid: "facili-tacct", until: new Date("2026-12-31"), endedAt: null },
  ],
};
const DANA: Personne = {
  username: "dana",
  fullname: "Dana Petit",
  startups: ["facili-tacct"],
  rattachementsManuels: [],
};

function acces(
  resourceId: string,
  role: string,
  compte: Partial<AccesLu["compte"]> & { handle: string },
  firstSeenAt = ARRIVEE,
): AccesLu {
  return {
    resourceId,
    role,
    firstSeenAt,
    compte: {
      id: compte.handle,
      matchMethod: "EMAIL_EXACT",
      personne: null,
      compteDeService: null,
      ...compte,
    },
  };
}

describe("les services d'une startup, tirés de la collecte", () => {
  it("montre qui tient les ressources rattachées et leurs contenus, et signale qui n'est pas de l'équipe", () => {
    // Given Facili-TACCT, à qui un opérateur a rattaché son projet Scalingo et son équipe
    // GitHub, et rien d'autre : ni l'organisation qui contient l'équipe, ni l'équipe Dev.
    // Le projet porte deux applications, dont une que la collecte a vue après le
    // rattachement.
    const ressources = [
      ressource("org", "github", "Organisation incubateur-ademe"),
      ressource("equipe-tacct", "github", "Équipe TACCT", "org"),
      ressource("equipe-dev", "github", "Équipe Dev", "org"),
      ressource("projet-tacct", "scalingo", "tacct"),
      ressource("tacct-prod", "scalingo", "tacct-prod, osc-fr1", "projet-tacct"),
      ressource("tacct-preprod", "scalingo", "tacct-preprod, osc-fr1", "projet-tacct"),
      ressource("autre-app", "scalingo", "autre-app, osc-fr1", "autre-projet"),
    ];
    const rattachements = [
      {
        id: "r-projet",
        resourceId: "projet-tacct",
        createdBy: "antoine.conegero",
        createdAt: RATTACHEMENT,
      },
      {
        id: "r-equipe",
        resourceId: "equipe-tacct",
        createdBy: "antoine.conegero",
        createdAt: RATTACHEMENT,
      },
    ];
    const lus = [
      acces("tacct-prod", "collaborator", { handle: "lina@exemple.fr", personne: LINA }),
      acces("tacct-preprod", "limited", { handle: "bastien@exemple.fr", personne: BASTIEN }),
      acces(
        "tacct-preprod",
        "owner",
        { handle: "ci@exemple.fr", compteDeService: "Déploiement CI" },
        PLUS_TARD,
      ),
      acces("tacct-prod", "owner", { handle: "ci@exemple.fr", compteDeService: "Déploiement CI" }),
      acces("equipe-tacct", "member", {
        handle: "lina-gh",
        matchMethod: "GITHUB_LOGIN",
        personne: LINA,
      }),
      acces("equipe-tacct", "member", { handle: "camille-gh", personne: CAMILLE }),
      acces("equipe-tacct", "member", {
        handle: "dana",
        matchMethod: "HEURISTIC",
        personne: DANA,
      }),
      acces("equipe-tacct", "member", { handle: "AntoineConegero", matchMethod: "NONE" }),
      // Hors du périmètre de la startup : une équipe non rattachée, l'organisation qui
      // contient l'équipe rattachée, et l'application d'un autre projet.
      acces("equipe-dev", "member", { handle: "lina-gh", personne: LINA }),
      acces("org", "admin", { handle: "lina-gh", personne: LINA }),
      acces("autre-app", "owner", { handle: "lina@exemple.fr", personne: LINA }),
    ];

    // When on assemble ses services
    const services = assemblerLesServices({
      ghid: "facili-tacct",
      rattachements,
      ressources,
      acces: lus,
      aujourdHui: AUJOURD_HUI,
      nommage: NOMMAGE,
    });

    // Then chaque système vient sous son nom, avec ce qu'on lui a rattaché et ce que cela
    // couvre : le projet compte ses deux applications, l'équipe n'en contient aucune
    expect(services.map(({ systeme }) => systeme)).toEqual(["GitHub", "Scalingo"]);
    const [github, scalingo] = services;
    expect(github?.rattachees).toEqual([
      {
        rattachementId: "r-equipe",
        libelle: "Équipe TACCT",
        url: null,
        contenus: 0,
        rattacheeLe: RATTACHEMENT,
        rattacheePar: "antoine.conegero",
      },
    ]);
    expect(scalingo?.rattachees.map(({ libelle, contenus }) => [libelle, contenus])).toEqual([
      ["tacct", 2],
    ]);

    // Then les applications du projet sont couvertes sans avoir été rattachées une à une,
    // celle apparue après le rattachement comprise, et rien d'un autre projet n'y entre.
    // Un compte qui tient le même rôle sur deux applications n'occupe qu'une ligne, datée
    // de son plus ancien constat
    expect(
      scalingo?.acces.map(({ titulaire, role, ressources, constateDepuis }) => [
        titulaire,
        role,
        ressources.map(({ libelle }) => libelle),
        constateDepuis,
      ]),
    ).toEqual([
      [
        { type: "personne", username: "bastien.roux", fullname: "Bastien Roux", horsEquipe: true },
        "Collaborateur limité",
        ["tacct-preprod, osc-fr1"],
        ARRIVEE,
      ],
      [
        { type: "compte-de-service", libelle: "Déploiement CI" },
        "Propriétaire",
        ["tacct-preprod, osc-fr1", "tacct-prod, osc-fr1"],
        ARRIVEE,
      ],
      [
        { type: "personne", username: "lina.martin", fullname: "Lina Martin", horsEquipe: false },
        "Collaborateur",
        ["tacct-prod, osc-fr1"],
        ARRIVEE,
      ],
    ]);

    // Then sur l'équipe, un rattachement manuel en cours vaut appartenance, un compte sans
    // fiche reste visible comme tel, et une ressemblance de nom garde sa méthode pour que
    // l'écran la marque
    expect(
      github?.acces.map(({ compte, titulaire, rattachement, role }) => [
        compte,
        titulaire.type === "personne" ? [titulaire.username, titulaire.horsEquipe] : titulaire.type,
        rattachement,
        role,
      ]),
    ).toEqual([
      ["AntoineConegero", "isole", "NONE", "Membre"],
      ["camille-gh", ["camille.leroy", false], "EMAIL_EXACT", "Membre"],
      ["dana", ["dana", false], "HEURISTIC", "Membre"],
      ["lina-gh", ["lina.martin", false], "GITHUB_LOGIN", "Membre"],
    ]);

    // Then le contenant couvre vers le bas et jamais vers le haut : ni l'organisation de
    // l'équipe, ni l'équipe Dev, ni l'autre projet n'apparaissent
    const ressourcesVues = services.flatMap((service) =>
      service.acces.flatMap(({ ressources }) => ressources.map(({ libelle }) => libelle)),
    );
    expect(ressourcesVues).not.toContain("Organisation incubateur-ademe");
    expect(ressourcesVues).not.toContain("Équipe Dev");
    expect(ressourcesVues).not.toContain("autre-app, osc-fr1");
  });

  it("propose ce qui reprend le nom de la startup, sans ce qui est déjà pris ni le contenu de ce qu'il propose", () => {
    // Given toutes les ressources collectées, dont une équipe déjà rattachée à une startup
    // et un projet rattaché ailleurs avec son application
    const ressources = [
      ressource("org", "github", "Organisation incubateur-ademe"),
      ressource("equipe-tacct", "github", "Équipe TACCT", "org"),
      ressource("tacct-admin", "github", "TACCT Admin", "org"),
      ressource("equipe-dev", "github", "Équipe Dev", "org"),
      ressource("tacct-archive", "github", "Équipe TACCT archive", "org"),
      ressource("projet-tacct", "scalingo", "tacct"),
      ressource("tacct-prod", "scalingo", "tacct-prod, osc-fr1", "projet-tacct"),
      ressource("projet-divers", "scalingo", "divers"),
      ressource("tacct-legacy", "scalingo", "tacct-legacy, osc-fr1", "projet-divers"),
      ressource("projet-ancien", "scalingo", "ancien"),
      ressource("tacct-old", "scalingo", "tacct-old, osc-fr1", "projet-ancien"),
      ressource("equipe-ia", "github", "Équipe IA", "org"),
      ressource("ecolab-api", "scalingo", "ecolab-api, osc-fr1", "projet-divers"),
    ];
    const rattacheesQuelquePart = new Set(["tacct-archive", "projet-ancien"]);

    // When on cherche des suggestions pour Facili-TACCT
    const suggestions = suggererRessources({
      startup: { ghid: "facili-tacct", name: "Facili-TACCT" },
      ressources,
      rattacheesQuelquePart,
    });

    // Then le mot TACCT suffit, sans accents ni casse. Le projet est proposé seul, sans
    // son application qu'il couvrira. Une application d'un projet sans rapport l'est, elle,
    // puisque rien d'autre ne la couvrirait
    expect(suggestions.map(({ id }) => id)).toEqual([
      "equipe-tacct",
      "tacct-admin",
      "projet-tacct",
      "tacct-legacy",
    ]);

    // Then un pluriel ne sépare pas une startup de ses ressources, un mot de moins de quatre
    // lettres ne rapproche rien, et l'accent du nom ne compte pas
    expect(
      suggererRessources({
        startup: { ghid: "suivi-de-friche", name: "Suivi de friche" },
        ressources: [...ressources, ressource("equipe-friches", "github", "Équipe friches", "org")],
        rattacheesQuelquePart,
      }).map(({ id }) => id),
    ).toEqual(["equipe-friches"]);
    expect(
      suggererRessources({
        startup: { ghid: "sk-ia", name: "SK IA" },
        ressources,
        rattacheesQuelquePart,
      }),
    ).toEqual([]);
    expect(
      suggererRessources({
        startup: { ghid: "ecolab", name: "Écolab" },
        ressources,
        rattacheesQuelquePart,
      }).map(({ id }) => id),
    ).toEqual(["ecolab-api"]);
  });
});
