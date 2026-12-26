import { describe, expect, it } from "vitest";

import { CONNECTEURS, catalogueDOctroi, connecteur } from "@/connectors";
import type {
  Capability,
  CapabilityDecl,
  ConnectorContract,
  CredentialProbe,
  NonEmptyArray,
} from "@/core/connector";
import { resolveCapability } from "@/core/connector";
import { verifierProfils } from "@/core/octroi";
import type { Profil } from "@/core/policy";
import { politiqueJetable } from "@/test/politique-jetable";

/**
 * Les modèles de politique recopiés dans un répertoire jetable, parce que l'examen de
 * scope de GitHub lit les organisations déclarées : c'est ce trajet-là qu'on vérifie,
 * du fichier de politique jusqu'au verdict, et une doublure de configuration en
 * couperait le milieu.
 *
 * Posé dans le corps du module et non avant les imports : la politique se lit au
 * premier appel, et aucun import n'en déclenche la lecture.
 */
politiqueJetable("politique-registre");

/**
 * Les capacités qui agissent sur un système, et les seules à qui ce test impose une
 * voie inconditionnelle, quand un contrat les déclare : ce que l'outil promet de faire
 * doit rester faisable le jour où le credential tombe, et un runbook est justement ce
 * qui le rend faisable. Un connecteur qui ne déclare pas d'octroi ne promet rien, donc
 * ne se voit rien exiger.
 *
 * `list` n'en est pas et ne peut pas l'être : une collecte à la main ne remplit
 * aucune base, et lui exiger une voie manuelle reviendrait à déclarer un tier que
 * personne n'exécutera jamais.
 */
const ACTIONS: readonly Capability[] = ["grant", "revoke"];

const INSTANT = new Date("2026-08-25T09:00:00.000Z");

/**
 * Les credentials du contrat, sondés, et disponibles seulement s'ils sont nommés. Des
 * sondes explicites plutôt qu'une liste vide : ce qui se vérifie ici est le
 * comportement d'un credential constaté absent, pas celui d'un credential oublié.
 */
function sondes(contrat: ConnectorContract, disponibles: readonly string[]): CredentialProbe[] {
  return contrat.credentials.map((credential) => ({
    id: credential.id,
    available: disponibles.includes(credential.id),
    checkedAt: INSTANT,
  }));
}

function capacitesDe(contrat: ConnectorContract): [Capability, NonEmptyArray<CapabilityDecl>][] {
  return ACTIONS.flatMap((capacite) => {
    const voies = contrat.capabilities[capacite];
    return voies ? [[capacite, voies] as [Capability, NonEmptyArray<CapabilityDecl>]] : [];
  });
}

function contratDe(key: string): ConnectorContract {
  const trouve = connecteur(key);

  if (!trouve) {
    throw new Error(`le registre devrait porter ${key}`);
  }

  return trouve.contract;
}

describe("ce que les contrats du registre promettent", () => {
  it("ne promet aucune action qu'un credential absent ferait disparaître", () => {
    // Given le registre tel qu'il est, dont un connecteur en lecture seule
    expect(CONNECTEURS.map(({ contract }) => contract.key)).toEqual([
      "github",
      "notion",
      "scalingo",
      "monservicesecurise",
      "scaleway",
      "grafana",
      "vaultwarden",
      "teams-o365",
    ]);

    // Then les deux gestes du socle sont déclarés quelque part dans le registre. La
    // vérification est ici et non par contrat : ce qui suit n'oblige qu'une capacité
    // déjà déclarée, si bien qu'un connecteur en lecture seule y passerait sans un
    // mot, et cette ligne empêche la boucle de se vider en silence le jour où
    // l'octroi disparaîtrait de partout à la fois.
    const gestesDuRegistre = new Set(
      CONNECTEURS.flatMap(({ contract }) => capacitesDe(contract).map(([capacite]) => capacite)),
    );

    expect([...gestesDuRegistre].sort()).toEqual([...ACTIONS].sort());

    for (const { contract } of CONNECTEURS) {
      const declarees = capacitesDe(contract);

      expect(contract.runbook.length).toBeGreaterThan(0);

      for (const [capacite, voies] of declarees) {
        const ou = `${contract.key} / ${capacite}`;

        // Then une voie inconditionnelle existe, et elle est la dernière : les voies
        // se lisent du meilleur tier au moins bon, et une voie sans credential placée
        // avant une voie automatique la rendrait inatteignable.
        expect(
          voies.filter((voie) => voie.requires.length === 0),
          ou,
        ).toHaveLength(1);
        expect(voies.at(-1)?.requires, ou).toEqual([]);

        // Then aucun credential ne répond, et pourtant le geste reste praticable et
        // dit comment le faire. Un contrat qui tomberait à « none » ici promettrait
        // un tier qu'il ne peut pas tenir.
        const sansCredential = resolveCapability(
          capacite,
          voies,
          sondes(contract, []),
          contract.runbook,
        );

        expect(sansCredential.tier, ou).not.toBe("none");
        expect(sansCredential.decl, ou).toBeDefined();
        expect(sansCredential.runbook.length, ou).toBeGreaterThan(0);

        // Then le runbook tient jusque sur la voie automatique : un chemin auto qui
        // tombe redevient un chemin manuel, et il redevient manuel en pleine
        // exécution, quand plus personne n'a le temps d'écrire la marche à suivre.
        const avecTout = resolveCapability(
          capacite,
          voies,
          sondes(
            contract,
            contract.credentials.map(({ id }) => id),
          ),
          contract.runbook,
        );

        expect(avecTout.runbook.length, ou).toBeGreaterThan(0);
        expect(avecTout.decl, ou).toBe(voies[0]);
      }

      // Then la lecture, quand elle est déclarée, porte sa propre marche à suivre. Le
      // socle retombe sinon sur celle du contrat, qui dit comment retirer quelqu'un : un
      // opérateur venu d'un « Jamais lu » y lirait comment couper un accès, ce qui ne
      // répond pas à sa question. Une lecture qui tombe ne devient pas manuelle, elle
      // cesse, et ce qu'il faut alors dire est quoi vérifier pour qu'elle reparte.
      const lecture = contract.capabilities.list;
      if (lecture) {
        const ou = `${contract.key} / list`;
        const resolue = resolveCapability(
          "list",
          lecture,
          sondes(
            contract,
            contract.credentials.map(({ id }) => id),
          ),
          contract.runbook,
        );

        expect(resolue.runbook, ou).not.toBe(contract.runbook);
        expect(resolue.runbook.length, ou).toBeGreaterThan(0);

        // Then elle la garde quand aucun credential ne répond. Une capacité déclarée mais
        // hors d'atteinte a justement quelque chose à faire, et retomber alors sur le
        // runbook du contrat effacerait la seule marche à suivre qui vaille : celle de la
        // voie qu'on ne peut pas emprunter aujourd'hui.
        const sansRien = resolveCapability("list", lecture, sondes(contract, []), contract.runbook);

        expect(sansRien.tier, ou).toBe("none");
        expect(sansRien.degradedFrom?.missing, ou).toEqual(lecture[0].requires);
        expect(sansRien.runbook, ou).toBe(resolue.runbook);
      }
    }
  });

  it("dit au catalogue d'octroi exactement ce que les contrats déclarent", () => {
    const catalogue = catalogueDOctroi();

    // Then le catalogue que la vérification des profils consomme couvre le registre
    // entier : un connecteur qui en sortirait ferait refuser ses profils pour « clé
    // inconnue », c'est-à-dire pour la mauvaise raison.
    expect(catalogue.map(({ key }) => key)).toEqual(
      CONNECTEURS.map(({ contract }) => contract.key),
    );

    for (const systeme of catalogue) {
      const contrat = contratDe(systeme.key);

      expect(systeme.octroiDeclare).toBe(contrat.capabilities.grant !== undefined);
      expect(systeme.scopeSchema).toBe(contrat.scopeSchema);
    }

    // Then les trois premiers déclarent l'octroi : un profil qui les vise ne se fait plus
    // renvoyer vers un connecteur qui ne saurait pas donner. MonServiceSécurisé n'en
    // déclare aucun, son API étant en lecture seule, et Scaleway, Grafana, Vaultwarden et
    // Teams non plus, aucun de leurs connecteurs ne sachant donner.
    expect(catalogue.map(({ octroiDeclare }) => octroiDeclare)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("un octroi dont la voie automatique n'est pas praticable", () => {
  it("dit ce qui manque, et jamais le tier qu'il ne peut pas tenir", () => {
    // Given le contrat de GitHub, dont l'octroi automatique tient à un jeton
    // d'administration distinct de celui de la collecte
    const github = contratDe("github");
    const voies = github.capabilities.grant;

    if (!voies) {
      throw new Error("github devrait déclarer l'octroi");
    }

    const meilleure = voies[0];
    expect(meilleure.tier).toBe("auto");
    expect(meilleure.requires.length).toBeGreaterThan(0);

    // When le jeton d'administration est sondé et absent
    const degrade = resolveCapability("grant", voies, sondes(github, []), github.runbook);

    // Then le tier rendu est celui qui se tient vraiment, et le tier théorique ne
    // s'affiche que sous ce qui manque pour l'atteindre : un écran qui montrerait
    // « auto » ici laisserait attendre une action que rien ne déclenchera.
    expect(degrade.tier).toBe("manual");
    expect(degrade.tier).not.toBe(meilleure.tier);
    expect(degrade.degradedFrom).toEqual({
      tier: "auto",
      missing: [...meilleure.requires],
    });

    // Then le runbook est celui de l'octroi et non celui du contrat, qui dit comment
    // retirer : dégrader vers une marche à suivre qui fait l'inverse du geste
    // demandé est pire que ne rien afficher.
    expect(degrade.runbook).toBe(voies.at(-1)?.runbook);
    expect(degrade.runbook).not.toBe(github.runbook);
    expect(degrade.runbook).toContain("Inviter");

    // When le jeton d'administration répond
    const complet = resolveCapability(
      "grant",
      voies,
      sondes(github, [...meilleure.requires]),
      github.runbook,
    );

    // Then la voie automatique est reprise, sans rien à signaler
    expect(complet.tier).toBe("auto");
    expect(complet.degradedFrom).toBeUndefined();
    expect(complet.decl?.reversibleForDays).toBe(7);

    // Given le contrat de Notion, dont le jeton sait pourtant créer un membre
    const notion = contratDe("notion");
    const octroiNotion = notion.capabilities.grant;

    // When tous ses credentials répondent
    const avecTout = resolveCapability(
      "grant",
      octroiNotion,
      sondes(
        notion,
        notion.credentials.map(({ id }) => id),
      ),
      notion.runbook,
    );

    // Then l'octroi reste manuel et ne signale aucune dégradation : ce qui n'est pas
    // déclaré n'est pas une voie perdue, et afficher « auto » parce qu'un jeton
    // répond promettrait un tier que rien n'exécute.
    expect(avecTout.tier).toBe("manual");
    expect(avecTout.degradedFrom).toBeUndefined();
    expect(avecTout.runbook.length).toBeGreaterThan(0);
  });
});

describe("l'examen de scope que le registre attache à son connecteur", () => {
  it("refuse une administration sans terme, et le refus vient bien de la politique lue", () => {
    // Given le catalogue tel que le registre l'assemble, sans doublure d'examen ni de
    // configuration
    const catalogue = catalogueDOctroi();
    const github = catalogue.find(({ key }) => key === "github");

    // Then GitHub y arrive avec son examen. Ce rattachement porte tout ce qui suit :
    // sans lui, aucun scope ne serait plus jugé au-delà de sa forme, et la règle du
    // risque élevé s'éteindrait sans qu'une seule ligne ne proteste.
    expect(github?.examinerScope).toBeDefined();

    const profil = (scope: Record<string, unknown>, expiresInDays?: number): readonly Profil[] => [
      {
        key: "administration",
        label: "Administration de l'organisation",
        accesses: [
          {
            system: "github",
            scope,
            ...(expiresInDays === undefined ? {} : { expiresInDays }),
          },
        ],
      },
    ];

    const ADMIN = { organisation: "incubateur-ademe", role: "admin" };
    const MEMBRE = { organisation: "incubateur-ademe", role: "member" };

    // When un profil ouvre une administration d'organisation sans échéance
    const sansTerme = verifierProfils(profil(ADMIN), catalogue);

    // Then il est refusé, et le refus nomme ce que le scope ouvre et le champ à
    // écrire : « scope refusé » enverrait chercher une faute de forme là où la forme
    // est juste.
    expect(sansTerme).toHaveLength(1);
    expect(sansTerme[0]?.systeme).toBe("github");
    expect(sansTerme[0]?.motif).toContain("le rôle admin sur l'organisation incubateur-ademe");
    expect(sansTerme[0]?.motif).toContain("expiresInDays");

    // When la même administration porte une échéance
    // Then elle passe : la règle exige un terme, elle n'interdit pas l'accès
    expect(verifierProfils(profil(ADMIN, 180), catalogue)).toEqual([]);

    // Then un rôle ordinaire n'a jamais rien exigé, avec terme comme sans : ce qui
    // déclenche la règle est le risque que le connecteur attribue au scope, pas
    // l'octroi en général
    expect(verifierProfils(profil(MEMBRE), catalogue)).toEqual([]);

    // When le scope vise une organisation qu'aucune politique ne déclare
    const ailleurs = verifierProfils(
      profil({ organisation: "une-autre-organisation", role: "member" }),
      catalogue,
    );

    // Then il est refusé pour cette raison, ce qu'un schéma statique ne saurait pas
    // dire : la configuration résolue est donc bien arrivée jusqu'à l'examen, par le
    // registre et par lui seul
    expect(ailleurs).toHaveLength(1);
    expect(ailleurs[0]?.motif).toContain("connectors.github.organisations");
    expect(ailleurs[0]?.motif).toContain("incubateur-ademe");
  });
});

describe("la clé qu'un connecteur propose pour un compte machine", () => {
  it("réduit chaque forme de handle selon ce que son système produit, sans jamais inventer", () => {
    // Given les natures de handle que ce dépôt relève réellement.
    const github = contratDe("github");
    const notion = contratDe("notion");
    const scalingo = contratDe("scalingo");

    // Then un login GitHub se suffit : c'est déjà un identifiant court et stable, et le
    // réduire davantage lui ferait perdre ce qui le rend reconnaissable.
    expect(github.accountSlug({ handle: "m-marceau", externalId: "MDQ6VXNlcjEwNDI=" })).toBe(
      "m-marceau",
    );

    // Then une invitation GitHub porte l'adresse invitée, qui se détoure comme partout
    // ailleurs : la collecte y retombe quand le login n'existe pas encore.
    expect(github.accountSlug({ handle: "bot@incubateur.ademe.fr", externalId: "42" })).toBe(
      "bot-incubateur-ademe",
    );

    // Then l'invitation qui n'a ni login ni adresse ne donne aucune clé. La phrase que la
    // collecte fabrique pour la nommer n'identifie aucun compte, et « github-invitation-7 »
    // aurait l'air d'une clé alors qu'elle désigne un numéro de ligne.
    expect(github.accountSlug({ handle: "invitation 7", externalId: "7" })).toBe("");

    // Then Notion rend un nom d'usage, qui est souvent une adresse et parfois un nom
    // saisi à la main. Les deux se réduisent, mais pas de la même façon.
    expect(notion.accountSlug({ handle: "bot@incubateur.ademe.fr", externalId: "u-1" })).toBe(
      "bot-incubateur-ademe",
    );
    expect(notion.accountSlug({ handle: "Intégration CI", externalId: "u-2" })).toBe(
      "integration-ci",
    );

    // Then Scalingo ne rend jamais qu'une adresse, propriétaire comme collaborateur.
    expect(scalingo.accountSlug({ handle: "deploy@incubateur.ademe.fr", externalId: "us-9" })).toBe(
      "deploy-incubateur-ademe",
    );

    // Then MonServiceSécurisé ne collecte aucun compte aujourd'hui. Une adresse se réduirait
    // comme ailleurs, et rien d'autre ne donne de clé.
    const mss = contratDe("monservicesecurise");
    expect(mss.accountSlug({ handle: "referent@ademe.fr", externalId: "u-1" })).toBe(
      "referent-ademe",
    );
    expect(mss.accountSlug({ handle: "Référent", externalId: "u-2" })).toBe("");

    // Then Scaleway rend l'adresse d'un compte, et le nom d'une application derrière un préfixe
    // que la clé ne reprend pas.
    const scaleway = contratDe("scaleway");
    expect(scaleway.accountSlug({ handle: "incubateur@exemple.gouv.fr", externalId: "u-3" })).toBe(
      "incubateur-exemple-gouv",
    );
    expect(scaleway.accountSlug({ handle: "application NGC CMS", externalId: "a-1" })).toBe(
      "ngc-cms",
    );

    // Then Grafana rend un login, qui est tantôt un identifiant court, tantôt une adresse.
    const grafana = contratDe("grafana");
    expect(grafana.accountSlug({ handle: "c.rivet", externalId: "7" })).toBe("c-rivet");
    expect(grafana.accountSlug({ handle: "bot@incubateur.ademe.fr", externalId: "8" })).toBe(
      "bot-incubateur-ademe",
    );

    // Then Vaultwarden rend toujours une adresse, membre confirmé comme invité.
    const vaultwarden = contratDe("vaultwarden");
    expect(
      vaultwarden.accountSlug({ handle: "coffre@incubateur.ademe.fr", externalId: "u-4" }),
    ).toBe("coffre-incubateur-ademe");

    // Then Teams rend une adresse, sinon un nom d'affichage. Un compte que seul son
    // identifiant désigne ne donne aucune clé.
    const teams = contratDe("teams-o365");
    expect(teams.accountSlug({ handle: "bot.incubateur@ademe.fr", externalId: "u-5" })).toBe(
      "bot-incubateur-ademe",
    );
    expect(teams.accountSlug({ handle: "Bot Incubateur", externalId: "u-6" })).toBe(
      "bot-incubateur",
    );
    expect(teams.accountSlug({ handle: "u-7", externalId: "u-7" })).toBe("");
  });

  it("est promise par tous les contrats du registre, sans exception tolérée", () => {
    // Then aucun connecteur n'en est dispensé : un défaut générique ne se voit pas, et
    // celui qui aurait dû le remplacer ne se distinguerait pas de celui à qui il convient.
    for (const { contract } of CONNECTEURS) {
      expect(typeof contract.accountSlug).toBe("function");
    }
  });

  it("réserve le départ sans compte à quatre retraits faits à la main", async () => {
    // Given les connecteurs qui demandent leur retrait à chaque départ
    const concernes = CONNECTEURS.filter(({ contract }) => contract.departSansCompte);
    expect(concernes.map(({ contract }) => contract.key).sort()).toEqual([
      "grafana",
      "scaleway",
      "teams-o365",
      "vaultwarden",
    ]);

    // Then chacun rend une seule étape, à la main, sans qu'aucun compte ne lui soit remis
    for (const { contract, plan } of concernes) {
      const etapes = await plan(
        { kind: "revoke", subject: { kind: "person", username: "camille.rivet" } },
        undefined as never,
      );
      expect(etapes.map(({ systemKey, tier }) => [systemKey, tier])).toEqual([
        [contract.key, "manual"],
      ]);
    }
  });
});
