import { describe, expect, it } from "vitest";

import { NOMMAGE } from "@/lib/acces";

import { type CompteAvecSesAcces, lignesDAcces, resumeParSysteme } from "./acces";

const ARRIVEE = new Date("2025-11-03T02:00:00Z");
const RENTREE = new Date("2026-09-01T02:00:00Z");

function acces(role: string, label: string, firstSeenAt = ARRIVEE, url: string | null = null) {
  return { role, firstSeenAt, resource: { label, url } };
}

describe("l'état des lieux d'un membre, dans les mots de chaque système", () => {
  it("dit chaque accès sur chaque système, avec le rôle que le connecteur nomme, et le rôle brut faute de nom", () => {
    // Given un membre qui tient GitHub par son login et par une invitation à son adresse, le
    // workspace Notion, deux applications Scalingo, et un système qu'aucun connecteur ne nomme.
    const comptes: CompteAvecSesAcces[] = [
      {
        provider: "scalingo",
        handle: "noor@exemple.fr",
        matchMethod: "EMAIL_EXACT",
        grants: [
          acces("limited", "front-friches, osc-fr1", RENTREE),
          acces("collaborator", "api-friches, osc-fr1"),
        ],
      },
      {
        provider: "github",
        handle: "noor-gh",
        matchMethod: "GITHUB_LOGIN",
        grants: [
          acces(
            "admin",
            "Organisation incubateur-ademe",
            ARRIVEE,
            "https://github.com/incubateur-ademe",
          ),
          acces("member", "Équipe frontend", RENTREE),
        ],
      },
      {
        provider: "github",
        handle: "noor@exemple.fr",
        matchMethod: "EMAIL_EXACT",
        grants: [acces("invite:admin", "Organisation incubateur-ademe", RENTREE)],
      },
      {
        provider: "github",
        handle: "noor@exemple.fr",
        matchMethod: "EMAIL_EXACT",
        grants: [acces("invite:billing_manager", "Organisation partenaires", RENTREE)],
      },
      {
        provider: "notion",
        handle: "noor@exemple.fr",
        matchMethod: "EMAIL_EXACT",
        grants: [acces("member", "tout le système")],
      },
      {
        provider: "matomo",
        handle: "noor",
        matchMethod: "DECLARED",
        grants: [acces("admin", "Site de l'incubateur")],
      },
    ];

    // When on en tire les lignes de sa fiche et le résumé de sa startup
    const lignes = lignesDAcces(comptes, NOMMAGE);
    const resume = resumeParSysteme(comptes, NOMMAGE);

    // Then chaque accès est une ligne, rangée par système, puis par ressource, puis par rôle
    expect(
      lignes.map(({ systeme, compte, ressource, role }) => [systeme, compte, ressource, role]),
    ).toEqual([
      ["GitHub", "noor-gh", "Équipe frontend", "Membre"],
      [
        "GitHub",
        "noor@exemple.fr",
        "Organisation incubateur-ademe",
        "Invitation en attente (propriétaire de l'organisation)",
      ],
      ["GitHub", "noor-gh", "Organisation incubateur-ademe", "Propriétaire de l'organisation"],
      [
        "GitHub",
        "noor@exemple.fr",
        "Organisation partenaires",
        "Invitation en attente (billing_manager)",
      ],
      ["matomo", "noor", "Site de l'incubateur", "admin"],
      ["Notion", "noor@exemple.fr", "tout le système", "Membre"],
      ["Scalingo", "noor@exemple.fr", "api-friches, osc-fr1", "Collaborateur"],
      ["Scalingo", "noor@exemple.fr", "front-friches, osc-fr1", "Collaborateur limité"],
    ]);

    // And la date de constat et le lien de la ressource suivent l'accès qui les porte
    const proprietaire = lignes.find((ligne) => ligne.role === "Propriétaire de l'organisation");
    expect(proprietaire?.constateDepuis).toEqual(ARRIVEE);
    expect(proprietaire?.url).toBe("https://github.com/incubateur-ademe");
    expect(lignes.find((ligne) => ligne.role === "Collaborateur limité")?.constateDepuis).toEqual(
      RENTREE,
    );

    // And le résumé tient une ligne par système, avec ses rôles distincts
    expect(resume).toEqual([
      {
        systeme: "GitHub",
        roles: [
          "Invitation en attente (billing_manager)",
          "Invitation en attente (propriétaire de l'organisation)",
          "Membre",
          "Propriétaire de l'organisation",
        ],
        incertains: [],
      },
      { systeme: "matomo", roles: ["admin"], incertains: [] },
      { systeme: "Notion", roles: ["Membre"], incertains: [] },
      { systeme: "Scalingo", roles: ["Collaborateur", "Collaborateur limité"], incertains: [] },
    ]);
  });

  it("garde un rattachement par ressemblance en le marquant, et un compte sans accès dans le résumé seul", () => {
    // Given un compte GitHub rattaché sur une ressemblance de nom, et un compte Notion sans
    // aucun accès vivant
    const comptes: CompteAvecSesAcces[] = [
      {
        provider: "github",
        handle: "sacha-dev",
        matchMethod: "HEURISTIC",
        grants: [acces("member", "Organisation incubateur-ademe")],
      },
      { provider: "notion", handle: "sacha@exemple.fr", matchMethod: "EMAIL_EXACT", grants: [] },
    ];

    // When on en tire les lignes et le résumé
    const lignes = lignesDAcces(comptes, NOMMAGE);
    const resume = resumeParSysteme(comptes, NOMMAGE);

    // Then l'accès incertain est listé avec son rattachement, pour être signalé
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({
      systeme: "GitHub",
      compte: "sacha-dev",
      rattachement: "HEURISTIC",
      role: "Membre",
    });

    // And le résumé compte le rattachement incertain, et garde le système où rien n'est tenu
    expect(resume).toEqual([
      { systeme: "GitHub", roles: ["Membre"], incertains: [{ methode: "HEURISTIC", nombre: 1 }] },
      { systeme: "Notion", roles: [], incertains: [] },
    ]);
  });
});
