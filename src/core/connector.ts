import type { z } from "zod";

import type { AuditInput } from "@/core/audit";
import type { Acteur } from "@/core/dossier";
import type { OrigineFigee, SaisieAttendue } from "@/core/modele-plan";

/**
 * Ce qu'un connecteur sait faire. `reference` est la seule qui ne porte pas sur un accès :
 * elle dit qu'un système sait rendre les objets qu'une personne possède, là où `list` rend
 * ceux auxquels elle accède.
 *
 * Une étape porte aussi une capacité, qui dit sa nature. `reference` y désigne un geste sur
 * un objet possédé, archiver ou transférer, qui n'est ni un octroi ni une coupure : aucun
 * chemin qui lit `revoke` ne doit la voir.
 */
export type Capability = "list" | "grant" | "revoke" | "verify" | "reference";

/**
 * Ce qu'une étape de plan porte. `neutral` n'existe que là : une action déclarée qui
 * n'ouvre ni ne retire aucun accès, et qu'aucun connecteur ne sait donc annoncer.
 */
export type CapaciteDEtape = Capability | "neutral";

export type Tier = "auto" | "assisted" | "manual" | "none";

export type RiskLevel = "low" | "medium" | "high";

export type NonEmptyArray<T> = readonly [T, ...T[]];

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

export interface CredentialRef {
  id: string;
  source: "env" | "fgp";
  /** Portée réelle en clair. Un credential plus large que son usage est une dette assumée, pas une découverte au prochain audit. */
  scopeNote: string;
  /** Rattaché à une personne physique : meurt avec son départ ou sa déconnexion. */
  nominative: boolean;
}

export interface CredentialProbe {
  id: string;
  available: boolean;
  unavailableReason?: string;
  checkedAt: Date;
}

// ---------------------------------------------------------------------------
// Déclaration
// ---------------------------------------------------------------------------

export interface CapabilityDecl {
  /** Vide signifie inconditionnel : c'est le cas du chemin manuel, toujours disponible. */
  requires: readonly string[];
  /** "none" ne se déclare jamais, il résulte de l'absence de toute voie praticable. */
  tier: Exclude<Tier, "none">;
  reversibleForDays?: number;
  slaHours?: number;
  /** API non officielle, non versionnée ou non documentée. */
  fragile?: boolean;
  runbook?: string;
}

export interface ConnectorFeature {
  key: string;
  label: string;
  requires: readonly string[];
  /** Segment de route sous `/systemes/<key>/`, où l'écran de la fonctionnalité vit. */
  entrypoint: string;
}

export interface ConnectorContract {
  key: string;
  label: string;
  criticality: RiskLevel;
  /** Requis même quand tout est automatique : un chemin auto qui tombe redevient un chemin manuel. */
  runbook: string;
  credentials: readonly CredentialRef[];
  /** Ordonné du meilleur tier au moins bon. Une capability absente vaut "none". */
  capabilities: Partial<Record<Capability, NonEmptyArray<CapabilityDecl>>>;
  /**
   * Valide les scopes de grant, et fait foi sur ceux qu'un profil de la politique
   * déclare pour ce système. Converti en JSON Schema par `z.toJSONSchema` pour
   * générer les formulaires et pour afficher le scope attendu.
   *
   * Déclaratif, sans `.transform()`, pour la même raison que `configSchema`. Il ne
   * connaît pas la configuration résolue : ce qui s'y vérifie est la forme, jamais
   * l'appartenance d'une valeur à une liste déclarée ailleurs.
   *
   * Strict, y compris quand il n'attend aucun champ : dans un profil écrit à la
   * main, une clé inconnue est une faute de frappe, et un scope recopié d'un autre
   * système passerait sans un mot sous un schéma qui se contente de l'ignorer.
   */
  scopeSchema: z.ZodType;
  /**
   * Contrat de la clé `connectors.<key>` du fichier de politique. Absent quand le
   * connecteur ne se règle pas, auquel cas y poser une entrée est un refus.
   *
   * Aucun secret : ce fichier est versionné dans un dépôt lisible, et la page du
   * connecteur affiche la configuration résolue telle quelle. Les credentials
   * restent dans l'environnement.
   *
   * Déclaratif, sans `.transform()` : `z.toJSONSchema` lève dessus, et la saisie
   * assistée du fichier de politique en dérive.
   */
  configSchema?: z.ZodType;
  /** Fonctionnalités hors socle, qui ne passent ni par Person ni par AccessGrant. */
  features?: readonly ConnectorFeature[];
  /**
   * Réduit un compte constaté au fragment qui l'identifie, pour proposer la clé du
   * compte de service qu'on déclare depuis lui. Le socle préfixe ensuite avec `key`.
   *
   * Ici et non dans le socle, parce qu'un `handle` n'a pas la même nature d'un système
   * à l'autre, ni même d'une ligne à l'autre : GitHub rend un login, sinon une adresse,
   * sinon une phrase fabriquée faute des deux ; Notion rend un nom d'usage qui se trouve
   * souvent être une adresse ; Scalingo rend toujours une adresse. Une règle générique
   * serait fausse chez au moins un des trois, et fausse en silence : personne ne relit
   * une clé pré-remplie avant de la voir dans la liste, des mois plus tard.
   *
   * Obligatoire, et non facultative avec un défaut : un défaut ne se voit pas, et le
   * connecteur qui aurait dû le remplacer ne se distinguerait pas de celui à qui il
   * convient.
   *
   * Rend une chaîne vide quand rien n'identifie ce compte. La clé retombe alors sur le
   * seul nom du système, que la saisie corrige : proposer un fragment inventé serait
   * pire, la clé étant ce sur quoi un rattachement se fait ensuite.
   */
  accountSlug: (compte: { handle: string; externalId: string }) => string;
  /**
   * Le rôle d'un accès tel que la collecte l'écrit, dit pour qui le lit. Absent, ou muet sur
   * un rôle, l'écran montre le rôle brut : un rôle que personne n'a nommé reste visible.
   */
  libelleDuRole?: (role: string) => string;
  /**
   * Présent quand la collecte lit les ressources du système sans pouvoir lire qui y a
   * accès. La phrase s'affiche à la place des accès, que l'écran montrerait sinon vides :
   * zéro accès lu n'y voudrait pas dire zéro accès.
   *
   * À retirer le jour où le système expose ses accès et que le connecteur les collecte.
   */
  accesNonLus?: string;
  /**
   * Présent quand un départ interroge ce connecteur même si aucun compte n'est rattaché à la
   * personne. Réservé à un retrait à la main : sans credential la collecte ne lit rien, et un
   * compte ouvert sous une adresse personnelle ne se rattache pas seul.
   */
  departSansCompte?: true;
}

/**
 * Le `libelleDuRole` d'un connecteur dont les rôles tiennent dans une table fermée.
 * `Object.hasOwn` et non un accès direct : un rôle nommé « constructor » rendrait un membre
 * du prototype.
 */
export function nommerLesRoles(table: Readonly<Record<string, string>>): (role: string) => string {
  return (role) => (Object.hasOwn(table, role) ? (table[role] ?? role) : role);
}

// ---------------------------------------------------------------------------
// Résolution du tier effectif
// ---------------------------------------------------------------------------

export interface ResolvedCapability {
  capability: Capability;
  tier: Tier;
  decl?: CapabilityDecl;
  runbook: string;
  /** Renseigné quand une voie meilleure existe mais n'est pas praticable. Affiché dans le plan. */
  degradedFrom?: { tier: Tier; missing: readonly string[] };
}

export function resolveCapability(
  capability: Capability,
  decls: readonly CapabilityDecl[] | undefined,
  probes: readonly CredentialProbe[],
  contractRunbook: string,
): ResolvedCapability {
  const available = new Set(probes.filter((p) => p.available).map((p) => p.id));
  const missingOf = (decl: CapabilityDecl) => decl.requires.filter((id) => !available.has(id));

  const best = decls?.[0];
  const degradation = (from: CapabilityDecl) => ({
    degradedFrom: { tier: from.tier, missing: missingOf(from) },
  });

  for (const decl of decls ?? []) {
    if (missingOf(decl).length > 0) {
      continue;
    }
    return {
      capability,
      tier: decl.tier,
      decl,
      runbook: decl.runbook ?? contractRunbook,
      ...(best && decl !== best ? degradation(best) : {}),
    };
  }

  return {
    capability,
    tier: "none",
    // Celui de la meilleure voie déclarée, et le contrat seulement à défaut : une capacité
    // qu'aucun credential ne rend praticable a justement une marche à suivre, et c'est
    // celle de la voie qu'on ne peut pas emprunter aujourd'hui.
    runbook: best?.runbook ?? contractRunbook,
    ...(best ? degradation(best) : {}),
  };
}

/**
 * La capacité de recenser, telle que le connecteur la déclare et que ses credentials la
 * rendent praticable. Non déclarée, rien n'est sondé.
 */
export async function recensementPraticable(connector: Connector): Promise<boolean> {
  const declarees = connector.contract.capabilities.reference;
  if (!declarees) {
    return false;
  }
  const resolue = resolveCapability(
    "reference",
    declarees,
    await connector.probe(),
    connector.contract.runbook,
  );
  return resolue.tier !== "none";
}

export interface ResolvedFeature {
  feature: ConnectorFeature;
  available: boolean;
  /** Credentials qui manquent. Vide quand la fonctionnalité est praticable. */
  missing: readonly string[];
}

/**
 * Même règle que pour les capacités : ce qui est indisponible se dit, il ne se cache
 * pas. Une fonctionnalité qu'on masque faute de credential laisse croire qu'elle
 * n'existe pas, là où elle attend seulement un secret.
 *
 * De la donnée pure, sans le moindre composant : la ligne de commande doit pouvoir
 * dire qu'une fonctionnalité est indisponible sans charger d'interface.
 */
export function resolveFeatures(
  features: readonly ConnectorFeature[] | undefined,
  probes: readonly CredentialProbe[],
): readonly ResolvedFeature[] {
  const available = new Set(probes.filter((probe) => probe.available).map((probe) => probe.id));

  return (features ?? []).map((feature) => {
    const missing = feature.requires.filter((id) => !available.has(id));
    return { feature, available: missing.length === 0, missing };
  });
}

// ---------------------------------------------------------------------------
// Collecte
// ---------------------------------------------------------------------------

/**
 * Ce qu'un connecteur sait d'un compte et qu'aucune ressource ni aucun accès ne dit,
 * déjà rédigé pour être lu par un humain.
 *
 * Le socle ne l'interprète pas : il ne choisit ni l'ordre, ni le libellé, ni le
 * format, faute de quoi il faudrait qu'il connaisse chaque clé de chaque système,
 * c'est-à-dire qu'il interprète.
 */
export interface ObservedDetail {
  label: string;
  value: string;
}

export interface ObservedIdentity {
  externalId: string;
  idKind: "opaque" | "email" | "upn";
  handle: string;
  /** Sert au rapprochement initial. Une personne porte souvent plusieurs adresses. */
  emails?: readonly string[];
  lastActivityAt?: Date;
  /** Rendu tel quel, dans cet ordre, jamais interprété. Ce qui est un accès n'entre pas ici. */
  details?: readonly ObservedDetail[];
}

export interface ObservedResource {
  externalId: string;
  label: string;
  url?: string;
  /**
   * La clé de la ressource qui contient celle-ci, relevée dans le même passage. Absent vaut
   * « rien ne la contient », qui est le cas de la plupart des systèmes.
   *
   * Déclarée par la contenue et jamais par le contenant : dire la relation dans l'autre sens
   * obligerait le socle à réconcilier deux déclarations possibles du même fait, et rendrait la
   * sortie d'une ressource de son contenant indiscernable d'un relevé tronqué.
   *
   * Un seul niveau, et le socle refuse le reste.
   */
  parentExternalId?: string;
}

export interface ObservedGrant {
  identityExternalId: string;
  resourceExternalId?: string;
  role: string;
  lastActivityAt?: Date;
}

export interface CollectError {
  scope: string;
  message: string;
  itemRef?: string;
}

/**
 * Un objet possédé, relevé avec le destin que le connecteur lui fixe au départ de son
 * propriétaire. Ni accès ni révocable : une page créée par quelqu'un n'est pas un accès.
 */
export interface ObservedReference {
  resourceExternalId: string;
  /** Le compte qui possède l'objet. Absent quand aucun compte de la collecte ne le porte. */
  ownerIdentityExternalId?: string;
  fate: "archive" | "transfer" | "keep";
}

interface CollectPayload {
  itemsSeen: number;
  identities: readonly ObservedIdentity[];
  resources: readonly ObservedResource[];
  grants: readonly ObservedGrant[];
  /**
   * Présent si et seulement si la capacité `reference` est praticable. Absent veut dire
   * « pas regardé », une liste vide « regardé, rien » : les confondre ferait disparaître
   * tout l'inventaire d'un système le jour où son connecteur cesse de lire les objets.
   */
  references?: readonly ObservedReference[];
}

/** L'invariant « un run ok n'a avalé aucune erreur » est porté par le type, pas par la discipline de chaque connecteur. */
export type CollectResult =
  | ({ status: "ok"; errors?: undefined } & CollectPayload)
  | ({ status: "partial"; errors: NonEmptyArray<CollectError> } & CollectPayload)
  | { status: "failed"; errors: NonEmptyArray<CollectError> };

// ---------------------------------------------------------------------------
// Planification et exécution
// ---------------------------------------------------------------------------

/**
 * Un accès que la collecte a constaté sur le système interrogé, et dont le rattachement
 * autorise déjà une coupure. Un connecteur ne peut pas le deviner : il ne sait pas quelles
 * ressources une personne détient, et les relire à chaque calcul de plan coûterait une
 * lecture distante sur cinq sites d'appel.
 */
export interface ObservedAccess {
  identityExternalId: string;
  /** Le nom relevé du compte, pour qu'une étape nomme celui qu'elle vise. */
  identityHandle?: string;
  resourceExternalId?: string;
  /** Le libellé relevé, pour que l'étape se lise sans rien rouvrir. */
  resourceLabel?: string;
  role: string;
}

/**
 * Un accès qu'une étape de plan a ouvert et qu'aucune collecte ne rendra jamais, tel que
 * le socle l'a retrouvé sur cette étape.
 *
 * Le socle ne sait pas ce que `key` désigne : il la transporte, la stocke et la compare à
 * elle-même. Rédiger ce qui la solde appartient au connecteur qui l'a écrite.
 */
export interface OpenEngagement {
  key: string;
  /** Le libellé de l'étape qui l'a ouvert, figé ce jour-là. */
  label: string;
  /** Les paramètres de cette étape, tels qu'ils ont été approuvés. */
  params: Record<string, unknown>;
  /** Le terme décidé, quand il y en a un. */
  expiresAt?: Date;
  openedAt: Date;
}

/** Un objet possédé dont le destin appelle un geste au départ de son propriétaire. */
export interface OwnedReference {
  resourceExternalId: string;
  resourceLabel: string;
  url?: string;
  fate: "archive" | "transfer";
}

export type SubjectRef =
  | {
      kind: "person";
      username: string;
      /**
       * L'adresse dont le socle répond. Elle existe pour les systèmes qui invitent sur une
       * adresse et non sur un compte, lesquels n'ont par définition aucun identifiant à
       * viser tant que la personne n'est pas venue.
       */
      email?: string;
      /**
       * Les accès constatés sur ce système, et seulement ceux dont le rattachement en
       * autorise la coupure. Absent vaut « rien de sûr à couper », et le connecteur n'a
       * alors rien à proposer de ciblé.
       */
      acces?: readonly ObservedAccess[];
      /**
       * Les identifiants de la personne sur les systèmes, indexés par clé de système,
       * et seulement ceux dont on répond. Une identité rapprochée par ressemblance
       * n'y entre jamais : accorder un accès d'administration au compte de quelqu'un
       * d'autre parce qu'il lui ressemble est plus grave que de couper le mauvais.
       *
       * Une clé absente vaut « aucun identifiant fiable », et le connecteur dégrade
       * alors son octroi en manuel de lui-même : ce qui manque ici est une donnée, pas
       * un credential, donc ce n'est pas à `resolveCapability` de le dire.
       */
      handles?: Readonly<Record<string, string>>;
      /**
       * Les engagements ouverts sur ce système, tels que le socle les a retrouvés sur les
       * étapes qui les ont ouverts. Ils n'existent dans aucun `CollectResult`, et c'est
       * leur définition : sans eux, le départ se tairait sur ce que personne ne peut plus
       * observer.
       */
      engagements?: readonly OpenEngagement[];
      /**
       * Les objets que la personne possède sur ce système, quand leur destin appelle un
       * geste et que le rattachement de leur compte l'autorise.
       */
      references?: readonly OwnedReference[];
    }
  | { kind: "service"; key: string };

export interface Intent {
  kind: "grant" | "revoke";
  subject: SubjectRef;
  scope?: unknown;
}

export interface ManualTask {
  title: string;
  /**
   * Obligatoire pour un connecteur, qui doit dire comment faire ce que son API ne
   * fait pas. Facultatif pour une étape déclarée dans un modèle, dont le critère de
   * complétion suffit souvent à dire ce qu'il y a à faire.
   */
  runbook?: string;
  deeplink?: string;
  /** Ce que l'opérateur doit constater pour cocher. Sans ça, « fait » ne veut rien dire. */
  doneWhen: string;
  /**
   * La valeur que le pointage réclame quand cocher ne dit pas ce qui a été fait.
   *
   * Hors de l'empreinte comme le reste de la marche à suivre, à la différence de celle
   * d'un modèle : un opérateur réécrit un modèle entre deux plans, un connecteur ne
   * change la sienne qu'à une livraison.
   */
  saisie?: SaisieAttendue;
}

export interface PlannedStep {
  systemKey: string;
  capability: CapaciteDEtape;
  tier: Tier;
  action: string;
  /** Figé à la création du plan et jamais recalculé : ce qui est confirmé doit rester lisible dans deux ans. */
  label: string;
  params: Record<string, unknown>;
  riskLevel: RiskLevel;
  expectedState: unknown;
  reversibleForDays?: number;
  idempotencyKey: string;
  /** Présent dès que le tier n'est pas "auto". */
  manual?: ManualTask;
  /**
   * Le terme décidé de l'octroi, posé par le socle depuis le profil et jamais par un
   * connecteur : c'est la politique qui décide de la durée d'un accès, pas le système
   * qui l'ouvre.
   *
   * Hors de `params`, donc hors de l'empreinte, et c'est voulu : la date est absolue
   * et comptée depuis l'instant du calcul, si bien qu'un plan recalculé une seconde
   * plus tard se déclarerait obsolète tout seul.
   */
  grantExpiresAt?: Date;
  /**
   * L'origine déclarée de l'étape : quel modèle l'a demandée, sous quelle clé, et
   * quelle saisie elle attendait. Un connecteur ne le pose jamais, et son absence
   * signifie exactement « cette étape vient d'un système ». La saisie d'un connecteur
   * vit dans `manual`.
   */
  template?: OrigineFigee;
  /**
   * Qui doit faire ce geste, et qui doit contrôler ce qui en sera déclaré. Absents,
   * l'étape revient à l'opérateur et se croit sur parole, ce qu'ont toujours été les
   * étapes qu'un connecteur calcule.
   *
   * Dans l'empreinte, à la différence de `grantExpiresAt` : qui doit agir et qui doit
   * contrôler font partie de ce qu'un opérateur approuve en confirmant, là où une
   * échéance absolue comptée depuis l'instant du calcul rendrait tout plan obsolète
   * une seconde plus tard.
   */
  expectedActor?: Acteur;
  validationBy?: Acteur;
  /**
   * Ce que cette étape ouvre et qu'aucune collecte ne rendra jamais, sous la forme que le
   * connecteur émetteur a choisie. Le socle la transporte, la stocke et la compare à
   * elle-même : il ne l'interprète jamais, ce qu'elle désigne n'ayant de sens que pour le
   * connecteur qui l'a écrite.
   *
   * Présente si et seulement si ce que l'étape ouvre ne reparaîtra pas dans le
   * `CollectResult` de ce connecteur. Une clé de trop fait proposer deux fois la même
   * coupure au départ, sous deux clés d'idempotence que le dédoublonnage ne rapproche pas ;
   * une clé qui manque laisse un accès que plus rien ne nomme.
   *
   * **Deux engagements peuvent vivre sous la même clé, et le connecteur émetteur doit les
   * distinguer en aval.** Le socle rend chaque ligne ouverte sans les plier, une émission
   * n'étant pas idempotente : deux passages sous la même clé ouvrent deux accès, chacun
   * avec son terme, dont aucun ne ferme l'autre. Un connecteur qui en tire des étapes de
   * reprise y met donc de quoi les séparer, l'instant d'ouverture par exemple, faute de
   * quoi le dédoublonnage n'en garde qu'une et solde le plus long des deux avant l'heure.
   *
   * Hors de l'empreinte, comme `grantExpiresAt` : elle ne dit rien de plus que
   * l'`idempotencyKey` de l'étape qui la porte, et l'y mettre déclarerait obsolète tout
   * plan en vol le jour où un connecteur reformule ses clés.
   */
  engagementKey?: string;
}

/**
 * `ALREADY_PRESENT` est le symétrique d'`ALREADY_ABSENT` et jamais une relecture de
 * celui-ci : sous une étape d'octroi, l'écran afficherait « déjà absent ».
 */
export type PrecheckResult =
  | { state: "READY" }
  | { state: "ALREADY_ABSENT" }
  | { state: "ALREADY_PRESENT" }
  | { state: "STALE"; expected: unknown; actual: unknown };

/**
 * Ce qu'une étape remet et que le socle doit ranger : un credential émis pour quelqu'un,
 * dont une moitié se garde et l'autre se rend une seule fois.
 *
 * Il passe par le socle plutôt que par le connecteur qui l'a obtenu, et ce n'est pas un
 * détour : aucun fichier de `src/connectors/` n'importe `@/lib/db`, et leur en ouvrir
 * l'accès ferait du contrat une façade. Un connecteur dit ce qu'il a obtenu, le socle
 * décide de ce qui s'écrit et de ce qui se rend.
 */
export interface CredentialRemis {
  key: string;
  label: string;
  purpose: string;
  provider: string;
  /** Qui le détient et qui en répond : la personne que l'étape vise. */
  ownerUsername: string;
  blob: string;
  target: string;
  scopes: NonEmptyArray<string>;
  expiresAt: Date;
  /** Ce qui ne se garde pas : rendu une fois à l'écran, jamais écrit, jamais journalisé. */
  aRemettre: string;
}

export type StepOutcome =
  | {
      state: "SUCCEEDED";
      reversibleUntil?: Date;
      evidence?: string;
      /**
       * Absent sur la quasi-totalité des étapes, et c'est la forme voulue : une étape qui
       * ouvre un accès sur un compte existant n'a rien à ranger, seule celle qui fabrique
       * un credential en a.
       */
      credential?: CredentialRemis;
    }
  | { state: "ALREADY_ABSENT" }
  | { state: "ALREADY_PRESENT" }
  | { state: "FAILED"; error: string; retryable: boolean };

export interface RunContext {
  runId: string;
  now: Date;
  /** Forcé à true par ACTIONS_ENABLED=false, sans modification de code. */
  dryRun: boolean;
  audit: (event: AuditInput) => void;
}

/**
 * Ce qu'un connecteur constate du système distant avant de le lire, et qui n'est ni
 * un credential ni un compte : la forme de la réponse.
 */
export interface Diagnosis {
  /** Vide quand tout est conforme. Non vide, la lecture n'a pas lieu. */
  findings: readonly CollectError[];
}

/** Une ressource désignée comme la collecte la rend, par son identifiant, son libellé ou son adresse. */
export type RessourceNommee = { externalId: string } | { label: string } | { url: string };

export function designe(
  ressource: RessourceNommee,
  lue: { externalId: string; label: string; url: string | null },
): boolean {
  if ("externalId" in ressource) return lue.externalId === ressource.externalId;
  return "label" in ressource ? lue.label === ressource.label : lue.url === ressource.url;
}

export interface AccesDUnOctroi {
  ressource: RessourceNommee;
  /** La ressource dont le retrait emporte celle-ci : les deux ne vont pas dans un même plan. */
  parent?: RessourceNommee & Pick<AccesDUnOctroi, "couverts">;
  /** Les rôles relevés qui tiennent l'accès accordé. */
  roles: readonly string[];
  /** Les rôles relevés que l'octroi suffit à expliquer : le sien et les plus faibles. */
  couverts: readonly string[];
}

export interface Connector {
  readonly contract: ConnectorContract;

  probe: () => Promise<readonly CredentialProbe[]>;

  /**
   * Ausculte le système distant avant de le lire, et décide si la lecture a lieu.
   *
   * Une collecte ne voit que ce qui la casse : un champ requis qui disparaît fait
   * écarter les fiches, donc rend un run non `ok`, donc n'efface personne. Un champ
   * facultatif qui disparaît, lui, ne casse rien et dérive en silence, en laissant
   * pour seul signe des rattachements qui cessent lentement de se faire.
   *
   * Chaque connecteur choisit donc à sa conception : porter un diagnostic quand ce
   * qu'il lit est trop peu spécifié pour se fier au hasard, ou laisser la collecte
   * échouer d'elle-même quand elle suffit. Un diagnostic qui rapporte quoi que ce
   * soit interdit la lecture plutôt que de la laisser conclure sur une forme dont on
   * ne sait plus ce qu'elle veut dire.
   */
  diagnose?: (ctx: RunContext) => Promise<Diagnosis>;

  list?: (ctx: RunContext) => Promise<CollectResult>;

  plan: (intent: Intent, ctx: RunContext) => Promise<readonly PlannedStep[]>;

  /**
   * Les étapes qu'un accès de profil ouvre, décidées sans rien lire.
   *
   * Synchrone quand `plan` ne l'est pas, et ce n'est pas un raccourci : `plan` a le
   * droit d'interroger son système pour affiner ce qu'il propose, décider des étapes
   * d'un octroi ne lit rien. Un assemblage d'arrivée se prouve ainsi sans rien
   * brancher, et son empreinte ne dépend ni de l'horloge ni du réseau.
   *
   * Le scope arrive tel que `scopeSchema` l'a rendu, jamais autrement, et le sujet
   * complet : c'est sous `handles` que le connecteur trouve, ou ne trouve pas,
   * l'identifiant dont le socle répond. Une clé absente le fait dégrader en manuel de
   * lui-même, ce qui manque étant une donnée et non un credential.
   *
   * Absent, chaque accès de profil visant ce système sort en étape manuelle portant le
   * runbook du contrat : une ligne d'arrivée qui manque est le mode de panne que ce
   * produit existe pour éviter. Présent, il devient la seule voie de ce qui dépend du
   * profil, et `plan` cesse d'émettre le même geste sur un octroi sans scope, faute de
   * quoi le même octroi serait proposé deux fois sous deux clés que le dédoublonnage
   * ne rapprocherait pas.
   */
  planifierOctroi?: (scope: unknown, subject: SubjectRef) => readonly PlannedStep[];

  /**
   * Les étapes qui retirent un seul accès constaté, d'une personne qui reste dans
   * l'incubateur.
   *
   * `plan` appelé en `revoke` coupe tout un système : ses paramètres sont ceux d'un départ,
   * et l'appeler pour un changement d'équipe fermerait davantage que ce qui est demandé.
   * Absent, le socle émet une étape manuelle qui nomme la ressource et le compte.
   */
  planifierRetrait?: (acces: ObservedAccess, subject: SubjectRef) => readonly PlannedStep[];

  /**
   * Ce que la collecte relève quand l'accès qu'une étape d'octroi a ouvert est tenu : la
   * ressource, et les rôles sous lesquels elle le range.
   *
   * Un même rôle se tient sur plusieurs ressources d'un système, deux applications ou deux
   * organisations : sans la ressource, un octroi plus récent ailleurs masquerait un accès
   * échu, et un accès gardé ailleurs le ferait croire tenu. Et la collecte ne range pas
   * toujours un accès accordé sous le rôle que l'étape nomme, une invitation en attente
   * portant le sien chez GitHub. Absente, ou `undefined` pour une étape, le système se
   * juge sur le rôle de l'étape seul.
   */
  accesDeLOctroi?: (step: Pick<PlannedStep, "action" | "params">) => AccesDUnOctroi | undefined;

  /**
   * La ressource qu'une étape de départ coupe à elle seule, quand le départ en compte une par
   * ressource. Absente, ou `undefined` pour une étape, le retrait se juge sur tout le système.
   */
  ressourceDuRetrait?: (
    step: Pick<PlannedStep, "action" | "params">,
  ) => RessourceNommee | undefined;

  /** Séparé de execute pour que le socle traite ALREADY_ABSENT, ALREADY_PRESENT et STALE de façon uniforme, sans que chaque connecteur ait à le savoir. */
  precheck?: (step: PlannedStep, ctx: RunContext) => Promise<PrecheckResult>;

  /** Absent quand aucune voie automatique n'existe : le socle produit alors la tâche manuelle du step. */
  execute?: (step: PlannedStep, ctx: RunContext) => Promise<StepOutcome>;
}
