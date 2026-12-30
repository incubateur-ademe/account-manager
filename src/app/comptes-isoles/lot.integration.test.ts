import { describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/db";

/**
 * Un lot écrit compte par compte : un échec se borne à sa ligne, et chaque ligne voit ce
 * que la précédente vient d'écrire. Seule une vraie base tient ces deux garanties.
 */

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireOperateur: vi.fn(async () => ({ username: "operatrice.exemple", voie: "ESPACE_MEMBRE" })),
}));

const { confirmerPropositionsEnLot, declarerMachinesEnLot, rattacherEnLot } = await import("./lot");

// `prisma` est un mandataire sans propriété propre : l'espion se pose sur le client qu'il sert.
const clientReel = () =>
  (globalThis as unknown as { prisma: { $transaction: (...args: unknown[]) => unknown } }).prisma;

async function semerUnCompte(provider: string, handle: string, personId?: string) {
  const { id } = await prisma.externalIdentity.create({
    data: {
      provider,
      externalId: `ext-${handle}`,
      handle,
      matchMethod: personId ? "HEURISTIC" : "NONE",
      personId: personId ?? null,
    },
    select: { id: true },
  });
  await prisma.finding.create({
    data: {
      kind: "UNREGISTERED",
      dedupKey: `${id}:UNREGISTERED`,
      severity: "MEDIUM",
      externalIdentityId: id,
    },
  });
  return id;
}

const semerUnePersonne = (username: string, source: "BETA" | "LOCAL") =>
  prisma.person.create({ data: { username, fullname: username, source }, select: { id: true } });

function saisie(ids: readonly string[], champs: Record<string, string> = {}): FormData {
  const formulaire = new FormData();
  for (const id of ids) {
    formulaire.append("id", id);
  }
  for (const [nom, valeur] of Object.entries(champs)) {
    formulaire.set(nom, valeur);
  }
  return formulaire;
}

const relire = (id: string) =>
  prisma.externalIdentity.findUniqueOrThrow({
    where: { id },
    select: { personId: true, serviceAccountId: true, matchMethod: true },
  });

const constatsOuverts = () => prisma.finding.count({ where: { closedAt: null } });

const audits = (lot: string, action: string) =>
  prisma.auditEvent.count({ where: { correlationId: lot, action } });

describe("traiter les comptes isolés en lot", () => {
  it("confirme chaque compte à la personne lue sur sa ligne, et borne les échecs", async () => {
    // Given deux personnes du référentiel, une fiche locale sans aucun compte, et six
    // comptes, dont un déjà tranché ailleurs et deux qui visent la même fiche locale.
    const claire = await semerUnePersonne("claire.durand", "BETA");
    const noe = await semerUnePersonne("noe.martin", "BETA");
    const locale = await semerUnePersonne("fiche.locale", "LOCAL");
    const deClaire = await semerUnCompte("github", "claire-d", claire.id);
    const deNoe = await semerUnCompte("notion", "noe@exemple.invalid", claire.id);
    const tranche = await semerUnCompte("github", "deja-tranche");
    await prisma.externalIdentity.update({
      where: { id: tranche },
      data: { personId: noe.id, matchMethod: "DECLARED" },
    });
    const premier = await semerUnCompte("github", "local-1");
    const second = await semerUnCompte("notion", "local-2@exemple.invalid");
    const sansFiche = await semerUnCompte("github", "sans-fiche");

    // When on confirme le tout, plus un compte disparu, un compte étant posté deux fois.
    const ids = [deClaire, deClaire, deNoe, tranche, premier, second, sansFiche, "disparu"];
    const resultat = await confirmerPropositionsEnLot(
      null,
      saisie(ids, {
        [`cible-${deClaire}`]: claire.id,
        [`cible-${deNoe}`]: noe.id,
        [`cible-${tranche}`]: claire.id,
        [`cible-${premier}`]: locale.id,
        [`cible-${second}`]: locale.id,
        [`cible-${sansFiche}`]: "fiche-supprimee",
      }),
    );
    if (resultat === null || !("lot" in resultat)) {
      throw new Error(`Lot refusé : ${JSON.stringify(resultat)}`);
    }

    // Then trois comptes passent, et chacun des autres est nommé. Le second compte de la
    // fiche locale est refusé parce que le premier vient d'y entrer dans ce même lot.
    expect(resultat).toMatchObject({ total: 7, traites: 3 });
    expect(resultat.echecs.map((echec) => echec.id)).toEqual([
      tranche,
      second,
      sansFiche,
      "disparu",
    ]);
    expect(resultat.echecs[1]?.detail).toContain("fiche.locale");
    expect(resultat.echecs[3]?.nom).toBe("Compte introuvable");

    expect(await relire(deClaire)).toMatchObject({ personId: claire.id, matchMethod: "DECLARED" });
    // La ressemblance désignait quelqu'un d'autre : c'est la personne envoyée qui compte.
    expect(await relire(deNoe)).toMatchObject({ personId: noe.id, matchMethod: "DECLARED" });
    expect(await relire(tranche)).toMatchObject({ personId: noe.id });
    expect(await relire(premier)).toMatchObject({ personId: locale.id, matchMethod: "DECLARED" });
    expect(await relire(second)).toMatchObject({ personId: null, matchMethod: "NONE" });

    // And seuls les constats des trois comptes traités se referment, sans clôture humaine.
    expect(await constatsOuverts()).toBe(3);
    const clos = await prisma.finding.findMany({
      where: { closedAt: { not: null } },
      select: { closedBy: true, externalIdentityId: true },
    });
    expect(clos.map((constat) => constat.externalIdentityId).sort()).toEqual(
      [deClaire, deNoe, premier].sort(),
    );
    expect(clos.every((constat) => constat.closedBy === null)).toBe(true);

    // And le journal retrouve le lot entier par son seul identifiant.
    await expect
      .poll(() => audits(resultat.lot, "identite.rattachement"), { timeout: 5_000, interval: 25 })
      .toBe(3);
  });

  it("ne laisse entrer qu'un compte quand deux lots visent la même fiche locale en même temps", async () => {
    // Given plusieurs fiches locales sans compte, visées chacune par deux comptes. Une
    // seule paire pourrait passer à la suite l'une de l'autre et ne rien éprouver.
    const paires = await Promise.all(
      Array.from({ length: 6 }, async (_, rang) => {
        const username = `fiche.${rang}`;
        const fiche = await semerUnePersonne(username, "LOCAL");
        const propose = await semerUnCompte("github", `propose-${rang}`);
        const designe = await semerUnCompte("notion", `designe-${rang}`);
        return { username, fiche, propose, designe };
      }),
    );

    // When deux opérateurs partent ensemble, l'un par la proposition, l'autre par le nom.
    const resultats = await Promise.all(
      paires.flatMap(({ username, fiche, propose, designe }) => [
        confirmerPropositionsEnLot(null, saisie([propose], { [`cible-${propose}`]: fiche.id })),
        rattacherEnLot(null, saisie([designe], { cible: username })),
      ]),
    );

    // Then chaque fiche ne porte qu'un compte, et l'autre lot demande de confirmer.
    for (const [rang, { username, fiche }] of paires.entries()) {
      expect(await prisma.externalIdentity.count({ where: { personId: fiche.id } })).toBe(1);
      const refus = JSON.stringify(resultats.slice(rang * 2, rang * 2 + 2));
      expect(refus).toContain(`« ${username} » n'est connue que par`);
    }
  });

  it("rattache à un seul détenteur, après confirmation quand sa fiche ne tient qu'à ses comptes", async () => {
    // Given une fiche locale, un compte de service Scalingo, et trois comptes isolés.
    const locale = await semerUnePersonne("fiche.locale", "LOCAL");
    const machine = await prisma.serviceAccount.create({
      data: {
        key: "bot-scalingo",
        label: "Bot",
        purpose: "Déploie",
        ownerUsername: "claire.durand",
        reviewEveryDays: 90,
        provider: "scalingo",
      },
      select: { id: true },
    });
    const github = await semerUnCompte("github", "un");
    const notion = await semerUnCompte("notion", "deux@exemple.invalid");
    const scalingo = await semerUnCompte("scalingo", "bot@exemple.invalid");

    // When on désigne la fiche locale sans confirmer, then rien n'est écrit.
    const champs = { cible: "fiche.locale" };
    expect(await rattacherEnLot(null, saisie([github, notion], champs))).toMatchObject({
      confirmationRequise: true,
    });
    expect((await relire(github)).personId).toBeNull();
    expect(await constatsOuverts()).toBe(3);

    // When on confirme, then les deux comptes y vont.
    expect(
      await rattacherEnLot(null, saisie([github, notion], { ...champs, confirme: "oui" })),
    ).toMatchObject({ total: 2, traites: 2, echecs: [] });
    expect((await relire(github)).personId).toBe(locale.id);
    expect((await relire(notion)).personId).toBe(locale.id);

    // When on vise le compte de service avec un compte d'un autre système dans le lot,
    // then seul celui du même système y va.
    const autre = await semerUnCompte("github", "trois");
    const versMachine = await rattacherEnLot(
      null,
      saisie([autre, scalingo], { cible: "bot-scalingo" }),
    );
    expect(versMachine).toMatchObject({ total: 2, traites: 1, echecs: [{ id: autre }] });
    expect(await relire(scalingo)).toMatchObject({
      serviceAccountId: machine.id,
      personId: null,
      matchMethod: "DECLARED",
    });
    expect((await relire(autre)).serviceAccountId).toBeNull();

    // When une écriture tombe en panne et qu'un autre opérateur tranche le compte suivant
    // entre la lecture et l'écriture.
    const noe = await semerUnePersonne("noe.martin", "BETA");
    const suivant = await semerUnCompte("notion", "quatre@exemple.invalid");
    const dernier = await semerUnCompte("notion", "cinq@exemple.invalid");
    const enPanne = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const transaction = prisma.$transaction as unknown as (...args: unknown[]) => unknown;
    const ecriture = vi.spyOn(clientReel(), "$transaction");
    ecriture
      .mockRejectedValueOnce(new Error("base coupée"))
      .mockImplementationOnce(async (...args) => {
        await prisma.externalIdentity.update({
          where: { id: suivant },
          data: { personId: noe.id, matchMethod: "DECLARED" },
        });
        return transaction(...args);
      });
    const interrompu = await rattacherEnLot(
      null,
      saisie([autre, suivant, dernier], { ...champs, confirme: "oui" }),
    );
    ecriture.mockRestore();
    enPanne.mockRestore();

    // Then le lot va jusqu'au bout, et la décision de l'autre opérateur tient.
    expect(interrompu).toMatchObject({
      total: 3,
      traites: 1,
      echecs: [{ id: autre }, { id: suivant }],
    });
    expect((await relire(autre)).personId).toBeNull();
    expect((await relire(suivant)).personId).toBe(noe.id);
    expect((await relire(dernier)).personId).toBe(locale.id);

    // And un détenteur inconnu refuse le lot entier.
    expect(await rattacherEnLot(null, saisie([autre], { cible: "inconnue" }))).toHaveProperty(
      "erreur",
    );
  });

  it("déclare un compte de service par compte coché, sans qu'une clé prise arrête le lot", async () => {
    // Given trois comptes, dont l'un donnerait une clé déjà prise.
    const pris = await semerUnCompte("scalingo", "bot-pris@exemple.invalid");
    const premier = await declarerMachinesEnLot(
      null,
      saisie([pris], { purpose: "Sonde", ownerUsername: "claire.durand", reviewEveryDays: "90" }),
    );
    expect(premier).toMatchObject({ traites: 1 });
    const cle = await prisma.serviceAccount.findFirstOrThrow({ select: { key: true } });
    await prisma.externalIdentity.update({
      where: { id: pris },
      data: { serviceAccountId: null, matchMethod: "NONE" },
    });
    const libre = await semerUnCompte("github", "bot-libre");
    const inconnu = await semerUnCompte("systeme-sans-connecteur", "bot-perdu");

    // When on déclare les trois.
    const resultat = await declarerMachinesEnLot(
      null,
      saisie([pris, inconnu, libre], {
        purpose: "Déploie les applications",
        ownerUsername: "claire.durand",
        reviewEveryDays: "120",
      }),
    );

    // Then le dernier passe malgré les deux échecs qui le précèdent.
    expect(resultat).toMatchObject({
      total: 3,
      traites: 1,
      echecs: [{ id: pris }, { id: inconnu }],
    });
    const declare = await relire(libre);
    expect(declare).toMatchObject({ personId: null, matchMethod: "DECLARED" });
    const machine = await prisma.serviceAccount.findUniqueOrThrow({
      where: { id: declare.serviceAccountId ?? "" },
      select: { key: true, provider: true, purpose: true, reviewEveryDays: true },
    });
    expect(machine).toMatchObject({
      provider: "github",
      purpose: "Déploie les applications",
      reviewEveryDays: 120,
    });
    expect(machine.key).not.toBe(cle.key);
    expect((await relire(pris)).serviceAccountId).toBeNull();
    expect(await prisma.serviceAccount.count()).toBe(2);
    expect(await prisma.person.count()).toBe(0);
  });
});
