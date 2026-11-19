import { describe, expect, it } from "vitest";

import { lignesDAcces } from "@/core/acces";
import type { MatchMethod } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";

import { lireLesAcces, NOMMAGE } from "./acces";

/**
 * Ce que la fiche d'un membre a le droit d'appeler ses accès, contre une vraie base.
 *
 * La vie d'un accès se lit à deux étages, le compte et l'accès, chacun avec sa date de
 * disparition, et la personne se lit à travers le compte. Un double écrit à la main ne
 * tiendrait pas ces trois filtres sans réécrire un moteur. Les libellés et l'ordre se
 * tiennent plus bas, dans `src/core/acces.test.ts`.
 */

const ARRIVEE = new Date("2025-11-03T02:00:00Z");
const RENTREE = new Date("2026-09-01T02:00:00Z");
const DEPART = new Date("2026-10-15T02:00:00Z");

async function personne(username: string): Promise<string> {
  const creee = await prisma.person.create({
    data: { username, fullname: username, source: "BETA" },
    select: { id: true },
  });
  return creee.id;
}

async function ressource(
  provider: string,
  externalId: string,
  label: string,
  parent?: string,
): Promise<void> {
  await prisma.resource.create({
    data: {
      provider,
      externalId,
      label,
      ...(parent
        ? { parent: { connect: { provider_externalId: { provider, externalId: parent } } } }
        : {}),
    },
  });
}

async function compte(
  provider: string,
  externalId: string,
  handle: string,
  personId: string | null,
  matchMethod: MatchMethod,
  disparu: Date | null = null,
): Promise<void> {
  await prisma.externalIdentity.create({
    data: {
      provider,
      externalId,
      handle,
      matchMethod,
      ...(personId ? { person: { connect: { id: personId } } } : {}),
      ...(disparu ? { vanishedAt: disparu } : {}),
    },
  });
}

async function acces(
  provider: string,
  compteExterne: string,
  ressourceExterne: string,
  role: string,
  constate: Date,
  disparu: Date | null = null,
): Promise<void> {
  await prisma.accessGrant.create({
    data: {
      role,
      firstSeenAt: constate,
      ...(disparu ? { vanishedAt: disparu } : {}),
      externalIdentity: {
        connect: { provider_externalId: { provider, externalId: compteExterne } },
      },
      resource: {
        connect: { provider_externalId: { provider, externalId: ressourceExterne } },
      },
    },
  });
}

describe("les accès d'un membre, lus en base", () => {
  it("ne rend que les accès vivants des comptes vivants, et seulement à qui les tient", async () => {
    // Given Alix, qui tient l'organisation GitHub et une équipe, a quitté une autre équipe,
    // collabore sur une application Scalingo rangée sous un projet, a un compte Notion
    // rattaché par ressemblance, et un ancien compte Scalingo supprimé
    const alix = await personne("alix.exemple");
    const bea = await personne("bea.exemple");

    await ressource("github", "incubateur-ademe", "Organisation incubateur-ademe");
    await ressource("github", "incubateur-ademe#1", "Équipe data", "incubateur-ademe");
    await ressource("github", "incubateur-ademe#2", "Équipe frontend", "incubateur-ademe");
    await ressource("scalingo", "projet-friches", "Friches, osc-fr1");
    await ressource("scalingo", "app-friches", "api-friches, osc-fr1", "projet-friches");
    await ressource("notion", "(systeme)", "tout le système");

    await compte("github", "gh-alix", "alix-gh", alix, "GITHUB_LOGIN");
    await acces("github", "gh-alix", "incubateur-ademe", "admin", ARRIVEE);
    await acces("github", "gh-alix", "incubateur-ademe#1", "member", RENTREE);
    await acces("github", "gh-alix", "incubateur-ademe#2", "member", ARRIVEE, DEPART);

    await compte("scalingo", "sc-alix", "alix@exemple.fr", alix, "EMAIL_EXACT");
    await acces("scalingo", "sc-alix", "app-friches", "collaborator", RENTREE);

    await compte("notion", "nt-alix", "alix@exemple.fr", alix, "HEURISTIC");
    await acces("notion", "nt-alix", "(systeme)", "member", ARRIVEE);

    await compte("scalingo", "sc-ancien", "alix@ancien.fr", alix, "DECLARED", DEPART);
    await acces("scalingo", "sc-ancien", "app-friches", "limited", ARRIVEE);

    // And Béa et un compte que personne ne réclame tiennent eux aussi l'organisation
    await compte("github", "gh-bea", "bea-gh", bea, "GITHUB_LOGIN");
    await acces("github", "gh-bea", "incubateur-ademe", "member", RENTREE);
    await compte("github", "gh-isole", "inconnu", null, "NONE");
    await acces("github", "gh-isole", "incubateur-ademe", "member", RENTREE);

    // When on lit les accès d'Alix
    const lus = await lireLesAcces([alix]);

    // Then seule Alix est rendue, avec ses seuls accès vivants, ressemblance comprise
    expect([...lus.keys()]).toEqual([alix]);
    const lignes = lignesDAcces(lus.get(alix) ?? [], NOMMAGE);
    expect(
      lignes.map(({ systeme, compte, ressource, role, rattachement }) => [
        systeme,
        compte,
        ressource,
        role,
        rattachement,
      ]),
    ).toEqual([
      ["GitHub", "alix-gh", "Équipe data", "Membre", "GITHUB_LOGIN"],
      [
        "GitHub",
        "alix-gh",
        "Organisation incubateur-ademe",
        "Propriétaire de l'organisation",
        "GITHUB_LOGIN",
      ],
      ["Notion", "alix@exemple.fr", "tout le système", "Membre", "HEURISTIC"],
      ["Scalingo", "alix@exemple.fr", "api-friches, osc-fr1", "Collaborateur", "EMAIL_EXACT"],
    ]);
    expect(lignes.find((ligne) => ligne.ressource === "Équipe data")?.constateDepuis).toEqual(
      RENTREE,
    );

    // When on lit les deux membres d'un coup, comme le fait la page d'une startup
    const ensemble = await lireLesAcces([alix, bea]);

    // Then chacun garde les siens, et le compte isolé n'est à personne
    expect(ensemble.get(alix)).toHaveLength(3);
    expect(
      lignesDAcces(ensemble.get(bea) ?? [], NOMMAGE).map(({ compte, role }) => [compte, role]),
    ).toEqual([["bea-gh", "Membre"]]);
  });
});
