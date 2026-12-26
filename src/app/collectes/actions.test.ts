import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Le seul chemin par lequel on sorte d'un plancher installé traverse une action de
 * serveur, et il n'est gardé nulle part ailleurs : le noyau sait reconnaître la
 * famille du périmètre, mais c'est cette action qui reçoit ce que l'écran poste, en
 * chaîne libre, et qui décide de l'écrire ou de la refuser. Une famille annoncée en
 * tête d'écran et refusée ici laisserait un bandeau dont le bouton rend une erreur,
 * c'est-à-dire exactement le défaut que cette sortie existe pour fermer.
 *
 * Ce qu'elle écrit décide ensuite de ce que la collecte datera : les nombres portés par
 * la ligne sont l'ampleur contre laquelle la chute du soir se mesure. Les prendre pour
 * argent comptant ferait de ce formulaire la porte par laquelle on choisit cette
 * ampleur, et c'est pourquoi ils se recalculent ici plutôt que de se croire.
 */
/** Une autorisation telle que la table la garde, dépensée ou non. */
interface AutorisationEnBase {
  provider: string;
  famille: string;
  reason: string;
  createdBy: string;
  /** Les nombres du refus tels que le bandeau les montrait à qui a tranché. */
  observe: number | null;
  reference: number | null;
  /** Et parmi eux celui qui dit ce qui arrivera à des personnes si la datation a lieu. */
  datables: number | null;
  consumedAt: Date | null;
}

/** Un passage tel que la table des runs le garde, et sa trace en JSON libre. */
interface RunEnBase {
  provider: string;
  startedAt: Date;
  error: unknown;
}

const base = vi.hoisted(() => ({
  autorisations: [] as AutorisationEnBase[],
  runs: [] as RunEnBase[],
  journal: [] as { action: string; targetId: string | null; result: string }[],
  /** Ce que chaque trace de lancement garde du choix, dans l'ordre des clics. */
  lancements: [] as unknown[],
  /** Combien de lancements le journal porte quand l'écran se relit. */
  lancementsAuRendu: [] as number[],
  /** Les systèmes demandés à chaque collecte partie, `null` valant pour tous. */
  collectes: [] as (readonly string[] | null | undefined)[],
}));

/**
 * Ce que la requête des autorisations énonce, et rien de plus.
 *
 * Les clés sont facultatives parce que c'est exactement ce qui se prouve ici : un
 * double qui rejouerait de son côté la condition qu'il reçoit rendrait sa disparition
 * du code de production invisible. Celle qui manquerait le plus est `consumedAt` : sans
 * elle, la première décision posée sur un système fermerait la sortie pour de bon, une
 * décision déjà dépensée continuant de passer pour en attente.
 */
interface FiltreDAutorisation {
  provider: string;
  famille: string;
  consumedAt?: null;
}

function attendue(posee: AutorisationEnBase, where: FiltreDAutorisation): boolean {
  return (
    posee.provider === where.provider &&
    posee.famille === where.famille &&
    (where.consumedAt === undefined || posee.consumedAt === where.consumedAt)
  );
}

vi.mock("@/lib/session", async () =>
  (await import("@/test/doubles/session")).sessionDe({
    username: "capucine.exemple",
    email: "capucine.exemple@beta.gouv.fr",
    nom: "Capucine Exemple",
  }),
);

vi.mock("@/lib/db", () => ({
  deconnecter: () => Promise.resolve(),
  prisma: {
    // Les passages tels quels, et c'est le point : ce que l'action compare à ce qu'on
    // lui poste, elle le retire de cette table par la fonction même que l'écran appelle
    // pour l'afficher. Un double qui rendrait des blocages tout faits laisserait les
    // deux côtés s'accorder chacun dans son coin.
    syncRun: {
      findMany: ({ where, take }: { where?: { provider?: string }; take: number }) =>
        Promise.resolve(
          base.runs
            .filter((run) => where?.provider === undefined || run.provider === where.provider)
            .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
            .slice(0, take)
            .map((run) => ({ provider: run.provider, error: run.error })),
        ),
    },
    scopeDropOverride: {
      findFirst: ({ where }: { where: FiltreDAutorisation }) => {
        const rang = base.autorisations.findIndex((posee) => attendue(posee, where));
        return Promise.resolve(rang === -1 ? null : { id: `autorisation-${rang + 1}` });
      },
      create: ({
        data,
      }: {
        data: {
          provider: string;
          famille: string;
          reason: string;
          createdBy: string;
          observe: number | null;
          reference: number | null;
          datables: number | null;
        };
      }) => {
        base.autorisations.push({ ...data, consumedAt: null });
        return Promise.resolve({ id: `autorisation-${base.autorisations.length}` });
      },
    },
  },
}));

vi.mock("@/lib/audit", () => {
  interface Entree {
    action: string;
    targetId?: string | null;
    result: string;
    after?: unknown;
  }
  const poser = (entree: Entree) => {
    if (entree.action === "sync.lancement") {
      base.lancements.push(entree.after);
    }
    base.journal.push({
      action: entree.action,
      targetId: entree.targetId ?? null,
      result: entree.result,
    });
  };
  // La ligne d'un lancement n'est en base qu'après un aller-retour, attendu ou non.
  const apresUnAllerRetour = async (entree: Entree) => {
    await new Promise((suite) => setTimeout(suite, 5));
    poser(entree);
  };
  return {
    audit: (entree: Entree) => {
      if (entree.action === "sync.lancement") {
        void apresUnAllerRetour(entree);
      } else {
        poser(entree);
      }
    },
    auditAttendu: apresUnAllerRetour,
  };
});

vi.mock("next/cache", () => ({
  revalidatePath: () => {
    base.lancementsAuRendu.push(base.lancements.length);
  },
}));
vi.mock("next/server", () => ({ after: (suite: () => Promise<void>) => suite() }));
vi.mock("@/lib/sync/executer", () => ({
  collecteEnCours: () => Promise.resolve(null),
  executerSync: (
    _maintenant: Date,
    _correlationId: string,
    _journal: unknown,
    systemes?: readonly string[] | null,
  ) => {
    base.collectes.push(systemes);
    return Promise.resolve(undefined);
  },
}));

const { autoriserDatation, lancerCollecte } = await import("./actions");

function poste(champs: Record<string, string | number>): FormData {
  const formulaire = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) {
    formulaire.set(cle, String(valeur));
  }
  return formulaire;
}

/** Le début d'un passage, à l'heure du traitement quotidien. */
function nuit(index: number): Date {
  return new Date(Date.UTC(2026, 8, 1 + index, 4, 30, 0));
}

/**
 * Trois nuits qui refusent la même chute du périmètre, chacune portant l'âge du relevé
 * qu'elle a laissé vieillir : c'est ce qui ouvre le bandeau. Les traces sont posées
 * telles qu'un passage les écrit, et non des blocages tout faits, pour que ce que
 * l'action retrouve soit ce que l'écran affiche et non ce qu'un double aurait décidé
 * pour eux deux.
 */
function plancherDuPerimetre(observe: number, reference: number, datables?: number): void {
  for (const passage of [1, 2, 3]) {
    base.runs.push({
      provider: "espace-membre",
      startedAt: nuit(passage),
      error: {
        refus: [{ famille: "perimetre", observe, reference, datables }],
        ageDuReleve: passage,
      },
    });
  }
}

/** Trois nuits qui refusent la même chute de comptes sur un système cible. */
function chuteDesComptes(provider: string, observe: number, reference: number): void {
  for (const passage of [1, 2, 3]) {
    base.runs.push({
      provider,
      startedAt: nuit(passage),
      error: { refus: [{ famille: "identites", observe, reference }] },
    });
  }
}

describe("ce que l'action de sortie accepte de l'écran qui l'appelle", () => {
  beforeEach(() => {
    base.autorisations.length = 0;
    base.runs.length = 0;
    base.journal.length = 0;
  });

  it("écrit la décision du périmètre comme celle des systèmes cibles, avec les nombres du bandeau", async () => {
    // Given le bandeau des blocages installés, qui annonce le plancher du périmètre au
    // même titre que ceux des systèmes cibles et poste la même chose.
    plancherDuPerimetre(9, 13, 11);
    chuteDesComptes("scalingo", 12, 31);

    // Given une longue série de collectes de GitHub seul, lancées depuis : elles ne
    // relisent pas le système bloqué et ne doivent pas l'effacer du bandeau.
    for (let relance = 0; relance < 80; relance += 1) {
      base.runs.push({ provider: "github", startedAt: nuit(10 + relance), error: null });
    }

    // When une opératrice tranche depuis ce bandeau-là, sur les nombres qu'il montre.
    const perimetre = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "quatre fins de mission groupées, vérifiées une par une",
        observe: 9,
        reference: 13,
        datables: 11,
      }),
    );

    // Then l'action l'accepte, la ligne est écrite pour la prochaine collecte avec
    // l'ampleur sur laquelle elle a été prise, et le journal garde nominativement la
    // décision avant elle.
    expect(perimetre).toBeNull();
    expect(base.autorisations).toEqual([
      {
        provider: "espace-membre",
        famille: "perimetre",
        reason: "quatre fins de mission groupées, vérifiées une par une",
        createdBy: "capucine.exemple",
        observe: 9,
        reference: 13,
        datables: 11,
        consumedAt: null,
      },
    ]);
    expect(base.journal).toEqual([
      { action: "sync.gardefou.autorise", targetId: "espace-membre", result: "SUCCESS" },
    ]);

    // When elle tranche aussi sur le garde-fou d'un système cible, depuis le même écran.
    const comptes = await autoriserDatation(
      null,
      poste({
        provider: "scalingo",
        famille: "identites",
        raison: "purge des comptes de test, vérifiée ce matin",
        observe: 12,
        reference: 31,
      }),
    );

    // Then rien ne l'en distingue : même porte, mêmes nombres figés, même trace.
    expect(comptes).toBeNull();
    expect(base.autorisations[1]).toMatchObject({
      provider: "scalingo",
      famille: "identites",
      observe: 12,
      reference: 31,
    });

    // When la même opératrice recommence alors que sa première décision attend encore.
    const seconde = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "les mêmes quatre départs",
        observe: 9,
        reference: 13,
        datables: 11,
      }),
    );

    // Then rien n'est écrit : une autorisation qui attend est une décision en cours,
    // et en empiler une seconde ferait lever le garde-fou deux fois.
    expect(seconde).toEqual({
      erreur: "Une autorisation attend déjà la prochaine lecture de ce système.",
    });
    expect(base.autorisations).toHaveLength(2);

    // When la collecte suivante dépense cette décision, et qu'une chute revient.
    const posee = base.autorisations[0];
    if (!posee) {
      throw new Error("la première décision devrait être en base");
    }
    posee.consumedAt = new Date("2026-09-05T04:30:00Z");
    const apres = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "trois départs de plus, vérifiés eux aussi",
        observe: 9,
        reference: 13,
        datables: 11,
      }),
    );

    // Then l'écran en accepte une nouvelle : ce qui interdit d'en poser une seconde est
    // qu'une décision attende, pas qu'il y en ait eu une. Confondre les deux fermerait
    // la sortie pour de bon dès le premier usage, et c'est le gel que ce lot existe
    // pour dénouer qui redeviendrait sans issue.
    expect(apres).toBeNull();
    expect(base.autorisations).toHaveLength(3);
    expect(base.journal).toHaveLength(3);

    // When ce qui arrive ne correspond à aucune famille que le noyau reconnaisse, la
    // valeur venant d'un formulaire et donc d'une chaîne libre.
    const inconnue = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "effectifs",
        raison: "au hasard",
        observe: 9,
        reference: 13,
        datables: 11,
      }),
    );

    // Then l'action refuse sans rien écrire, et sans rien journaliser non plus : une
    // intention refusée n'est pas une décision.
    expect(inconnue).toEqual({
      erreur: "Cette famille de garde-fou n'est pas dans la liste. Rechargez la page.",
    });
    expect(base.autorisations).toHaveLength(3);
    expect(base.journal).toHaveLength(3);
  });

  it("refuse les nombres qu'aucun écran du moment n'annonce, et le dit au lieu de les écrire", async () => {
    // Given le bandeau qui annonce neuf personnes contre treize.
    plancherDuPerimetre(9, 13, 11);

    // When ce qui arrive porte d'autres nombres que ceux-là : un onglet ouvert la
    // veille, dont le passage du soir a creusé la chute, ou un envoi fabriqué qui
    // choisit son ampleur.
    const autres = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "quatre fins de mission groupées, vérifiées une par une",
        observe: 3,
        reference: 13,
        datables: 11,
      }),
    );

    // Then l'action refuse, et rien n'est écrit. C'est tout l'objet du recalcul : crus
    // sur parole, ces nombres deviendraient l'ampleur contre laquelle la collecte
    // mesure la chute du soir, et le formulaire serait la porte par laquelle on écrit
    // la sienne.
    expect(autres).toEqual({
      erreur:
        "La chute a changé depuis l'affichage de cette page. Rechargez-la et décidez sur les nombres du jour.",
    });
    expect(base.autorisations).toEqual([]);
    expect(base.journal).toEqual([]);

    // When ce qui arrive porte bien les deux nombres du bandeau, mais une autre ampleur :
    // un onglet ouvert avant que la nuit ne fasse naître des fiches, ou un envoi qui
    // choisit ce que sa décision emportera.
    const autreAmpleur = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "quatre fins de mission groupées, vérifiées une par une",
        observe: 9,
        reference: 13,
        datables: 4,
      }),
    );

    // Then même refus, et c'est celui qui compte le plus des trois : les deux premiers
    // nombres comparent des tailles de listes, celui-là dit combien de personnes seraient
    // constatées parties. Cru sur parole, il ferait de ce formulaire la porte par
    // laquelle on écrit l'ampleur de son propre geste.
    expect(autreAmpleur?.erreur).toContain("Rechargez-la");
    expect(base.autorisations).toEqual([]);
    expect(base.journal).toEqual([]);

    // When ce qui arrive n'en porte aucun, comme le ferait une page d'avant que le
    // formulaire ne les poste.
    const muet = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "quatre fins de mission groupées, vérifiées une par une",
      }),
    );

    // Then même refus : une décision sans ampleur ne se mesure pas, et l'accueillir
    // reviendrait à écrire une ligne que la collecte écartera sans que personne ne
    // sache pourquoi.
    expect(muet?.erreur).toContain("Rechargez-la");
    expect(base.autorisations).toEqual([]);

    // When l'amont se répare pendant que l'onglet reste ouvert : plus aucun passage ne
    // refuse, et le bandeau n'a plus rien à annoncer.
    base.runs.length = 0;
    const guerie = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "quatre fins de mission groupées, vérifiées une par une",
        observe: 9,
        reference: 13,
        datables: 11,
      }),
    );

    // Then l'action refuse encore, et le dit autrement : la sortie ne s'offre que sous
    // un refus, et une décision posée sans lui attendrait un passage qui ne la prendra
    // peut-être jamais, en interdisant entre-temps d'en poser une autre.
    expect(guerie?.erreur).toContain("ne bloque plus rien");
    expect(base.autorisations).toEqual([]);
    expect(base.journal).toEqual([]);

    // When l'opératrice recharge et tranche sur les nombres que le bandeau annonce
    // désormais, la chute étant repartie plus creuse qu'hier.
    plancherDuPerimetre(3, 13, 10);
    const rechargee = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "sortie d'une startup entière, dix départs vérifiés ce matin",
        observe: 3,
        reference: 13,
        datables: 10,
      }),
    );

    // Then celle-là passe : le recalcul écarte les décisions prises sur un autre état,
    // il n'éteint pas la sortie.
    expect(rechargee).toBeNull();
    expect(base.autorisations).toEqual([
      {
        provider: "espace-membre",
        famille: "perimetre",
        reason: "sortie d'une startup entière, dix départs vérifiés ce matin",
        createdBy: "capucine.exemple",
        observe: 3,
        reference: 13,
        datables: 10,
        consumedAt: null,
      },
    ]);
  });

  it("refuse la décision qu'aucune ampleur ne mesure, plutôt que d'occuper la place avec elle", async () => {
    // Given un bandeau ouvert par un plancher dont le comptage n'a pas abouti : la
    // chute est là, l'ampleur qu'une datation emporterait n'est nulle part.
    plancherDuPerimetre(9, 13);

    // When l'opératrice tranche quand même, sur les deux nombres que le bandeau porte.
    const sansMesure = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "quatre fins de mission groupées, vérifiées une par une",
        observe: 9,
        reference: 13,
      }),
    );

    // Then l'action refuse et dit ce qui manque. L'accueillir aurait coûté plus qu'une
    // nuit : la borne du soir l'aurait écartée sans rien dater, et l'écran aurait refusé
    // toute autre décision jusque-là, si bien qu'une ligne condamnée d'avance aurait
    // fermé la seule sortie du garde-fou.
    expect(sansMesure).toEqual({
      erreur:
        "La dernière collecte n'a pas pu compter combien de personnes une datation ferait partir. Reprenez quand ce nombre sera de nouveau annoncé.",
    });
    expect(base.autorisations).toEqual([]);
    expect(base.journal).toEqual([]);

    // When le comptage répond de nouveau et le bandeau annonce les onze du geste.
    base.runs.length = 0;
    plancherDuPerimetre(9, 13, 11);
    const mesuree = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "onze départs, les arrivées de la panne comprises, vérifiés ce matin",
        observe: 9,
        reference: 13,
        datables: 11,
      }),
    );

    // Then celle-là passe : le refus du dessus tient à ce qui manquait, il n'éteint pas
    // la sortie.
    expect(mesuree).toBeNull();
    expect(base.autorisations).toHaveLength(1);
  });

  it("laisse un système cible décider sans ampleur, n'ayant chez lui rien à mesurer", async () => {
    // Given une chute de comptes sur un système cible, dont le refus ne porte aucune
    // ampleur et n'en portera jamais : sa référence est déjà un décompte de lignes
    // tenues pour vivantes, donc déjà la conséquence.
    chuteDesComptes("github", 4, 30);

    // When l'opératrice tranche sur les deux nombres que le bandeau lui montre.
    const cible = await autoriserDatation(
      null,
      poste({
        provider: "github",
        famille: "identites",
        raison: "purge d'une organisation, vérifiée compte par compte",
        observe: 4,
        reference: 30,
      }),
    );

    // Then elle passe. Le refus qui précède ne se transporte pas d'une famille à
    // l'autre : là où rien ne se mesure, l'absence d'ampleur n'est pas une panne, et
    // exiger ce nombre partout fermerait la sortie des deux systèmes qui n'en ont pas.
    expect(cible).toBeNull();
    expect(base.autorisations).toHaveLength(1);
    expect(base.autorisations[0]).toMatchObject({ provider: "github", datables: null });
  });

  it("referme la sortie le temps qu'un passage tourne, et la rouvre sur ce qu'il laisse", async () => {
    // Given le bandeau installé, sur lequel une décision passerait.
    plancherDuPerimetre(9, 13, 11);

    // When le passage du soir s'ouvre et n'a encore rien écrit, l'opératrice tranchant
    // sur les nombres que son onglet montre toujours. Un passage s'ouvre en échec et
    // sans trace : le dernier état de ce système ne refuse donc plus rien.
    base.runs.push({ provider: "espace-membre", startedAt: nuit(4), error: null });
    const pendant = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "quatre fins de mission groupées, vérifiées une par une",
        observe: 9,
        reference: 13,
        datables: 11,
      }),
    );

    // Then l'action refuse, et ce refus-là porte plus que lui-même : une décision posée
    // pendant un passage lui est postérieure de démarrage, donc il ne la consomme ni ne
    // la périme, et le relevé qu'il laisse derrière lui changerait la référence sous
    // elle. La borne du soir ne compare que l'observé parce que cette porte est fermée.
    expect(pendant?.erreur).toContain("ne bloque plus rien");
    expect(base.autorisations).toEqual([]);
    expect(base.journal).toEqual([]);

    // When ce passage se referme complet, ayant retrouvé tout le monde.
    base.runs.push({
      provider: "espace-membre",
      startedAt: nuit(5),
      error: { messages: [] },
    });
    const complet = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "quatre fins de mission groupées, vérifiées une par une",
        observe: 9,
        reference: 13,
        datables: 11,
      }),
    );

    // Then même refus, et pour la même raison qu'une page laissée ouverte sur un
    // garde-fou guéri : il n'y a plus rien à lever.
    expect(complet?.erreur).toContain("ne bloque plus rien");
    expect(base.autorisations).toEqual([]);

    // When le passage suivant refuse de nouveau la même chute.
    base.runs.push({
      provider: "espace-membre",
      startedAt: nuit(6),
      error: {
        refus: [{ famille: "perimetre", observe: 9, reference: 13, datables: 11 }],
        ageDuReleve: 6,
      },
    });
    const apres = await autoriserDatation(
      null,
      poste({
        provider: "espace-membre",
        famille: "perimetre",
        raison: "quatre fins de mission groupées, vérifiées une par une",
        observe: 9,
        reference: 13,
        datables: 11,
      }),
    );

    // Then la décision passe. La porte se referme le temps d'un passage et pas plus :
    // une opératrice qui clique pendant la collecte de nuit recharge et retrouve sa
    // sortie, là où un refus qui durerait la laisserait devant un bandeau sans issue.
    expect(apres).toBeNull();
    expect(base.autorisations).toEqual([
      {
        provider: "espace-membre",
        famille: "perimetre",
        reason: "quatre fins de mission groupées, vérifiées une par une",
        createdBy: "capucine.exemple",
        observe: 9,
        reference: 13,
        datables: 11,
        consumedAt: null,
      },
    ]);
    expect(base.journal).toEqual([
      { action: "sync.gardefou.autorise", targetId: "espace-membre", result: "SUCCESS" },
    ]);
  });
});

describe("les systèmes qu'une collecte lancée à la main va lire", () => {
  beforeEach(() => {
    base.journal.length = 0;
    base.collectes.length = 0;
    base.lancements.length = 0;
    base.lancementsAuRendu.length = 0;
  });

  it("lit ceux qui sont cochés, tous si rien ne l'est, et refuse une clé hors du registre", async () => {
    const cocher = (...cles: string[]) => {
      const formulaire = new FormData();
      for (const cle of cles) {
        formulaire.append("systeme", cle);
      }
      return formulaire;
    };

    // Given deux systèmes cochés, When la collecte part, Then elle ne reçoit que ceux-là
    expect(await lancerCollecte(null, cocher("github", "notion"))).toEqual({
      message: "Collecte lancée.",
    });
    expect(base.collectes).toEqual([["github", "notion"]]);

    // Then l'écran se relit une fois le lancement au journal : c'est là qu'il lit qu'une
    // collecte tourne, et il ne se suivrait jamais sans cela
    expect(base.lancementsAuRendu).toEqual([1, 1]);

    // Given aucune case cochée, Then la collecte est complète
    await lancerCollecte(null, cocher());
    expect(base.collectes[1]).toBeNull();

    // Then le journal garde le choix de la première, et la seconde n'en porte aucun
    expect(base.lancements).toEqual([
      { declenchement: "manuel", voie: "ESPACE_MEMBRE", systemes: ["github", "notion"] },
      { declenchement: "manuel", voie: "ESPACE_MEMBRE" },
    ]);

    // Given une clé inconnue parmi les cases, Then rien ne part et rien ne se journalise,
    // plutôt qu'une collecte amputée en silence du système demandé
    base.journal.length = 0;
    expect(await lancerCollecte(null, cocher("github", "inexistant"))).toEqual({
      erreur: "Un des systèmes choisis n'est pas dans la liste. Rechargez la page.",
    });
    expect(base.collectes).toHaveLength(2);
    expect(base.journal).toEqual([]);
  });
});
