import { z } from "zod";

const csv = z
  .string()
  .default("")
  .transform((value) =>
    value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
  );

/** Ce dont toute exécution a besoin, y compris la collecte en ligne de commande. */
/**
 * Déclarée mais vide vaut absente. Un modèle d'environnement copié tel quel porte
 * `JETON=` sans valeur, et refuser de démarrer là-dessus rendrait toute l'application
 * otage d'un credential qui se veut précisément facultatif.
 */
const jetonFacultatif = z
  .string()
  .optional()
  .transform((valeur) => (valeur === "" ? undefined : valeur));

const adresseFacultative = jetonFacultatif.pipe(z.url().optional());

/**
 * Les adresses des instances auto-hébergées qu'un connecteur interroge. Sans valeur par
 * défaut, chacune étant propre à son déploiement, et en https en production : le jeton du
 * connecteur voyage dans chaque requête.
 */
const ADRESSES_D_INSTANCE = ["GRAFANA_URL", "VAULTWARDEN_URL", "TEAMS_BOT_URL"] as const;

const coreSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

    DATABASE_URL: z.string().min(1),

    ESPACE_MEMBRE_URL: z.url().default("https://espace-membre.beta.gouv.fr"),
    ESPACE_MEMBRE_API_KEY: z.string().min(1),

    /** Faux par défaut : toute exécution est une simulation tant que rien ne l'autorise explicitement. */
    ACTIONS_ENABLED: z
      .string()
      .default("false")
      .transform((value) => value === "true"),

    OPERATORS: csv,
    BREAK_GLASS_USERNAMES: csv,

    /**
     * Facultatif, et c'est délibéré : un connecteur dont le credential manque se
     * résout au tier `none` et le dit, là où un démarrage refusé rendrait toute la
     * collecte otage d'un système parmi d'autres.
     */
    GITHUB_TOKEN: jetonFacultatif,

    /**
     * Facultatif pour la même raison, et il porte l'écriture là où le précédent ne
     * porte que la lecture. Son absence dégrade l'octroi GitHub en manuel, elle
     * n'empêche ni le démarrage ni la collecte.
     */
    GITHUB_ADMIN_TOKEN: jetonFacultatif,

    /**
     * Facultatif pour la même raison. À générer depuis le compte de service : Notion le
     * révoque au départ de la personne qui l'a créé comme à son changement de rôle, et
     * il porte l'écriture sur le workspace entier.
     */
    NOTION_SCIM_TOKEN: jetonFacultatif,

    /**
     * Facultatif pour la même raison. Sa portée est le compte entier : un jeton
     * Scalingo hérite de tous les droits du compte qui l'a créé, sur chaque
     * application et chaque base, et le fournisseur ne sait pas le restreindre.
     * D'où un seul jeton là où GitHub en porte deux, séparer lecture et écriture ne
     * cloisonnant rien quand les deux héritent du même compte.
     */
    SCALINGO_API_TOKEN: jetonFacultatif,

    /**
     * Facultative pour la même raison. Clé personnelle d'un référent MonServiceSécurisé,
     * en lecture seule : elle ne voit que les services dont son titulaire est contributeur,
     * et meurt avec son compte.
     */
    MSS_API_KEY: jetonFacultatif,

    /**
     * Facultative pour la même raison. Clé API Scaleway, avec les droits nécessaires à la
     * lecture des comptes, des groupes, des applications, des clés d'API et du journal d'audit
     * de l'organisation.
     */
    SCALEWAY_API_SECRET_KEY: jetonFacultatif,

    /**
     * L'organisation que la clé interroge. Un branchement et non une règle métier, d'où
     * l'environnement plutôt que la politique (ADR-0001).
     */
    SCALEWAY_ORGANIZATION_ID: jetonFacultatif.pipe(z.guid().optional()),

    /** L'instance Grafana que la collecte interroge. Un branchement, comme la précédente. */
    GRAFANA_URL: adresseFacultative,

    /**
     * Facultatif pour la même raison. Jeton d'un compte de service Grafana, avec les droits
     * nécessaires à la lecture des comptes et des équipes de l'organisation.
     */
    GRAFANA_TOKEN: jetonFacultatif,

    /** L'instance Vaultwarden que la collecte interroge. Un branchement, comme les précédentes. */
    VAULTWARDEN_URL: adresseFacultative,

    /**
     * Facultatifs pour la même raison. La clé d'API d'un compte dédié de Vaultwarden, en deux
     * moitiés : elle s'échange contre un porteur à chaque collecte.
     */
    VAULTWARDEN_CLIENT_ID: jetonFacultatif,
    VAULTWARDEN_CLIENT_SECRET: jetonFacultatif,

    /** L'organisation que la clé interroge. Un branchement, comme celle de Scaleway. */
    VAULTWARDEN_ORGANIZATION_ID: jetonFacultatif.pipe(z.guid().optional()),

    /** Le bot Teams de l'incubateur, que la collecte interroge. Un branchement, là encore. */
    TEAMS_BOT_URL: adresseFacultative,

    /**
     * Facultatif pour la même raison. Jeton d'appelant du bot Teams, qui détient seul l'accès
     * à Microsoft : cet outil ne porte aucun credential de l'annuaire.
     */
    TEAMS_BOT_TOKEN: jetonFacultatif,

    /**
     * Facultative, et pour la raison qui rend `SCALINGO_API_TOKEN` facultatif : son absence
     * dégrade l'émission de jetons en manuel, elle n'empêche ni le démarrage ni la collecte.
     *
     * Sans valeur par défaut, contrairement à `ESPACE_MEMBRE_URL` : une adresse de production
     * posée par le schéma est exactement ce que `vitest.config.ts` décrit comme le piège qui
     * fait sortir un appel réel d'un test ayant oublié de doubler son transport, et l'oubli
     * coûterait ici une émission que rien ne saurait reprendre.
     */
    FGP_URL: adresseFacultative,
  })
  .superRefine((valeurs, ctx) => {
    for (const nom of ADRESSES_D_INSTANCE) {
      const adresse = valeurs[nom];
      if (
        valeurs.NODE_ENV === "production" &&
        adresse !== undefined &&
        !adresse.startsWith("https://")
      ) {
        ctx.addIssue({
          code: "custom",
          path: [nom],
          message: "https obligatoire en production, le jeton voyageant dans chaque requête",
        });
      }
    }

    // L'émission poste le jeton de compte Scalingo, à portée compte entier, dans le corps
    // de la requête : en clair sur une adresse http. La documentation de déploiement
    // prescrit déjà https, mais c'est ce schéma qui fait foi sur l'environnement. Aucune
    // dérogation nommée pour la boucle locale : l'étage d'intégration tourne sous
    // `NODE_ENV=test`, que cette condition ne concerne pas.
    if (
      valeurs.NODE_ENV === "production" &&
      valeurs.FGP_URL !== undefined &&
      !valeurs.FGP_URL.startsWith("https://")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["FGP_URL"],
        message:
          "https obligatoire en production, le jeton de compte voyageant dans le corps de la requête d'émission",
      });
    }
  });

/**
 * Ce que seule l'application web exige. Le séparer évite qu'une collecte nocturne
 * échoue faute de configuration SMTP, dont elle n'a aucun usage.
 */
const webSchema = coreSchema
  .extend({
    AUTH_SECRET: z.string().min(1),

    /**
     * Facultatif en développement, où l'hôte ne ment pas. En production il devient
     * obligatoire : c'est lui qui construit les liens de connexion envoyés par
     * courriel, et son absence ne se verrait qu'au premier lien mort, c'est-à-dire
     * au moment précis où plus personne ne peut entrer pour diagnostiquer.
     */
    AUTH_URL: z.url().optional(),

    /**
     * Derrière un proxy, l'hôte vu par le serveur n'est pas celui vu par le
     * navigateur. NextAuth refuse par défaut de faire confiance à cet en-tête.
     */
    AUTH_TRUST_HOST: z
      .string()
      .default("false")
      .transform((value) => value === "true"),

    /**
     * URL de connexion nodemailer complète, identifiants compris :
     * `smtp://utilisateur:motdepasse@serveur:port`. Nommée d'après le protocole et
     * non d'après le courriel : `EMAIL_SERVER`, hérité de NextAuth v4, laissait
     * croire qu'on attendait un nom d'hôte et faisait chercher où poser le mot de
     * passe. Elle dit comment on envoie, là où `SMTP_EMAIL_FROM` dit au nom de qui.
     * Préfixe commun aux deux : dans une liste de quinze variables triée par nom,
     * ce qui relève du même sujet se retrouve côte à côte.
     */
    SMTP_URL: z.string().min(1),
    SMTP_EMAIL_FROM: z.email(),
  })
  .superRefine((valeurs, ctx) => {
    if (valeurs.NODE_ENV === "production" && !valeurs.AUTH_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_URL"],
        message:
          "obligatoire en production, les liens de connexion envoyés par courriel étant construits à partir d'elle",
      });
    }
  });

export type Env = z.infer<typeof coreSchema>;
export type WebEnv = z.infer<typeof webSchema>;

function parse<T>(schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(process.env);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  ${issue.path.join(".") || "(racine)"} : ${issue.message}`)
      .join("\n");
    throw new Error(`Configuration d'environnement invalide :\n${details}`);
  }

  return parsed.data;
}

/**
 * Validation différée au premier accès : le build Next collecte les routes sans
 * environnement renseigné, un fail-fast à l'import le ferait échouer.
 */
function lazy<T extends object>(schema: z.ZodType<T>): T {
  let cached: T | undefined;
  return new Proxy({} as T, {
    get(_target, property) {
      cached ??= parse(schema);
      return cached[property as keyof T];
    },
  });
}

export const env = lazy(coreSchema);
export const webEnv = lazy(webSchema);
