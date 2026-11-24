# Relever les comptes de l'organisation Scaleway

> Plan d'implémentation, sans ticket. Il s'appuie sur une sonde en lecture seule lancée le
> 2026-11-24 contre l'organisation de l'incubateur, et sur le
> code source du SDK Go officiel (`api/iam/v1alpha1`). La documentation Scaleway refuse les lectures
> automatiques, ce qui en est cité vient de sa source publique (`scaleway/docs-content`).

## Le besoin

- Lister les comptes qui ont accès à l'organisation Scaleway de l'incubateur.
- Les lier à une startup.
- Voir leur type d'accès.

Rien d'autre : ni les applications IAM, ni les clés d'API, ni les politiques, ni les projets. Ni octroi
ni retrait dans ce lot. Les services utilisés viendront peut-être en second niveau, voir « Hors
périmètre ».

## Ce que la sonde a constaté

- **Une seule organisation**, découpée en 18 projets.
- **19 comptes.** Un seul est `owner`, un compte institutionnel en `ademe.fr`. Les 18 autres sont
  `member`. 17 adresses sont en `beta.gouv.fr`, 2 n'y sont pas. 3 comptes sont verrouillés.
- **27 groupes**, dont 2 gérés par Scaleway (`All Users`, `All Applications`) qui rendent une liste de
  membres vide.
- **Les droits d'une personne passent tous par un groupe.** 24 politiques visent un groupe, 21 une
  application IAM, aucune une personne.
- **Chaque groupe `<startup>-admin` donne les mêmes droits** : `AllProductsFullAccess` sur les projets de
  la startup, et les six mêmes jeux sur l'organisation. Le nom du groupe dit donc le type d'accès. Les
  exceptions sont elles aussi des groupes, `IAM Managers` et `IAM Application Managers`, plus le
  propriétaire, qui a tous les droits.
- **Chaque liste annonce un `total_count`**, et chaque lecture a rendu exactement le total annoncé.
- **Les champs utiles sont tous remplis** : `type` vaut `owner` ou `member`, `locked` est présent sur
  chaque compte, et `status`, marqué obsolète par le SDK, est encore rendu.

## Ce qui existe aujourd'hui

**Le connecteur le plus proche est `monservicesecurise`** (`src/connectors/monservicesecurise.ts`). Il
sépare le transport de l'assemblage, retente une fois une lecture passagère (`avecReprise`, l. 99), rend
un run non `ok` sur une liste vide (l. 217), et ne déclare que `list`. Ses deux tests donnent la forme
à suivre : un test unitaire sur un lecteur doublé, un test de contrat qui s'ignore sans clé.

**La surveillance d'un champ facultatif existe chez Scalingo** (`src/connectors/scalingo.ts:651-692`) :
qu'aucune entrée ne porte le champ rend une erreur unitaire, et le run devient partiel.

**Les informations d'un compte ne s'affichent pas sur la fiche d'une personne.** `ObservedIdentity`
porte `details` (`src/core/connector.ts:270`), que `docs/architecture.md` §3.2 décrit comme ce qui sert à
décider sans servir à calculer. Elles ne se lisent que sur `/comptes-isoles`
(`src/app/comptes-isoles/page.tsx:26`) et sur la page de Scalingo (`src/ui/connecteurs/scalingo/parc.ts:130`).
La section « Comptes externes » de la fiche (`src/app/personnes/[username]/SectionComptesExternes.tsx`)
ne les montre pas.

**Rattacher une ressource à une startup existe** (ADR-0004, `src/lib/services-startup.ts`), pour toute
ressource collectée. Les suggestions par nom demandent un mot d'au moins quatre lettres en commun :
`ngc-admin`, `fcu-admin` ou `qfdmod-admin` ne seront pas suggérés, et se rattachent à la main.

**Les credentials facultatifs suivent un seul modèle** : `jetonFacultatif` dans `src/lib/env.ts` (l. 77
pour le dernier), vidés dans `vitest.config.ts:44-45` et `playwright.config.ts:131-132` pour qu'aucun
étage de test n'atteigne le vrai système.

## Décisions de conception

**Deux routes seulement : les comptes et les groupes.** `GET /iam/v1alpha1/users` et
`GET /iam/v1alpha1/groups`, filtrées par `organization_id`, paginées par 100. Ni politiques, ni règles,
ni projets, ni applications, ni clés. Une collecte coûte deux requêtes.

**Les ressources : l'organisation, et chaque groupe que Scaleway ne gère pas.**

- L'organisation est une ressource au libellé fixe, « Organisation Scaleway ». Lire son nom demanderait
  une route et un droit de plus.
- Un groupe devient une ressource intitulée `Groupe <nom>`.
- Les groupes gérés (`managed`) sont écartés, leur appartenance étant implicite et jamais listée.
- Les groupes qui ne contiennent que des applications sont gardés. Ils n'ont aucun accès relevé, et la
  liste des ressources reste stable quand un groupe se vide.
- Aucune contenance : rattacher l'organisation à une startup n'a pas de sens, et un groupe n'est pas
  un contenu de l'organisation au sens du socle.

**Les accès.**

- Chaque compte a un accès à l'organisation, de rôle `owner` ou `member`, repris tel quel du champ
  `type`. C'est la liste des comptes qui ont accès à l'organisation.
- Chaque appartenance d'un compte à un groupe retenu est un accès à ce groupe, de rôle `member`.
- L'appartenance d'une application IAM à un groupe est ignorée.
- `libelleDuRole` nomme `owner` « Propriétaire » et `member` « Membre ». Un type inconnu s'affiche brut.

**Le type d'accès se lit au nom du groupe, et le contenu du groupe n'est pas lu.** C'est le prix des
deux routes : si les droits de `ngc-admin` s'élargissent un jour, l'outil ne le verra pas.

**Les comptes.** `externalId` vaut l'identifiant du compte (`idKind: "opaque"`), `handle` et `emails`
son adresse. Le rapprochement se fait par l'adresse, comme pour Scalingo. `accountSlug` reprend
`fragmentDAdresse`, comme MonServiceSécurisé.

**« Verrouillé » est une information du compte, pas un rôle.** Un compte verrouillé porte
`details: [{ label: "État du compte", value: "verrouillé" }]`, le libellé que Notion emploie déjà
(`src/connectors/notion.ts:302`). En faire un rôle ferait disparaître puis réapparaître l'accès à chaque
verrouillage et déverrouillage, comme une coupure suivie d'un octroi. D'après la documentation, un
compte verrouillé ne peut plus se connecter et ses clés d'API perdent leurs droits, mais un
déverrouillage rend tout. Il reste donc dans la liste.

**Le lot s'en tient à Scaleway, et le socle ne change pas.** Le tag ne se voit donc que là où le socle
lit déjà `details` : sur `/comptes-isoles`, pour un compte qu'aucune personne ne réclame. La fiche d'une
personne ne le montre pas.

**L'exhaustivité se prouve par le total annoncé.** Une liste dont le nombre d'éléments lus diffère de
`total_count`, ou qui s'arrête sur une page vide avant le total, rend une erreur unitaire. Une liste de
comptes vide aussi, l'organisation ayant toujours son propriétaire.

**Les statuts du run.**

- La lecture des comptes échoue : `failed`.
- La lecture des groupes échoue : `partial`, avec les accès à l'organisation seuls. Rien ne se date
  comme disparu, et les appartenances gardent leur dernier état constaté.
- Un groupe cite un compte absent de la liste, ou un compte figure deux fois : erreur unitaire,
  `partial`.
- Aucun compte ne porte la clé `locked` : erreur unitaire, sur le modèle de la surveillance Scalingo.
  Sans elle, tous les verrous disparaîtraient en silence.

**La clé.** Création d'une clé API avec les droits nécessaires.

- Deux variables facultatives : `SCALEWAY_API_SECRET_KEY`, et `SCALEWAY_ORGANIZATION_ID`, validée
  comme un UUID.
- L'identifiant d'organisation va dans l'environnement et non dans la politique : il dit où la clé est
  branchée, pas une règle métier (ADR-0001). La clé n'ouvre d'ailleurs qu'une organisation.
- `SCALEWAY_API_KEY_ID` n'est pas lu, l'authentification ne passant que par le secret, dans l'en-tête
  `X-Auth-Token`.
- Le credential `scaleway:api` est disponible quand les deux variables le sont.
- Il est `nominative: true`, et `scopeNote` dit sobrement ce que la clé permet : « Clé API personnelle.
  Elle lit les comptes et les groupes de l'organisation, et porte aussi les autres droits de son
  titulaire. »

**Le contrat.**

- Clé `scaleway`, libellé « Scaleway », criticité `high` : un groupe `<startup>-admin` donne l'accès
  complet aux projets de production.
- `list` en `auto`, et rien d'autre. `scopeSchema` vaut `z.strictObject({})`.
- Le runbook du contrat dit comment retirer quelqu'un à la main dans la console. Celui de la lecture dit
  quoi vérifier quand la collecte tombe : que la clé est valide et porte toujours les droits
  nécessaires.
- Ni `diagnose` ni page de connecteur : les deux champs dont dépend le sens de la collecte sont
  surveillés par la collecte elle-même.

## Découpage en étapes

### Étape 0. La clé

Création d'une clé API avec les droits nécessaires, et pose des deux variables.

### Étape 1. L'environnement

- `src/lib/env.ts` : les deux variables, `jetonFacultatif` pour le secret et
  `jetonFacultatif.pipe(z.uuid().optional())` pour l'organisation.
- `.env.example` : leurs formes, sans valeur, sous la mention « LU PAR LE CODE ».
- `vitest.config.ts` et `playwright.config.ts` : les deux vidées, à côté de `MSS_API_KEY`.
- `docs/deploiement.md` : deux lignes dans la table des variables.

### Étape 2. Le connecteur

`src/connectors/scaleway.ts`, enregistré dans `CONNECTEURS` (`src/connectors/index.ts`), et la liste du
registre mise à jour dans `src/connectors/index.test.ts:75-80`.

- **Le transport.** Un lecteur `(chemin, page) => Promise<unknown>` derrière lequel vit `fetch`, avec
  un délai de 15 secondes et une reprise unique sur 408, 429, 5xx et délai dépassé, comme
  MonServiceSécurisé.
- **La lecture d'une liste paginée.** Une fonction qui enchaîne les pages jusqu'au total annoncé et
  rend les erreurs de troncature décrites plus haut.
- **Les schémas.** Calés sur ce que le connecteur lit et rien de plus :
  - un compte : `id`, `email`, `type` (chaîne non vide), `locked` facultatif ;
  - un groupe : `id`, `name`, `user_ids`, `managed` facultatif.

  Chaque fiche est lue séparément par `lireChaque`.
- **L'assemblage.** Une fonction pure qui rend comptes, ressources et accès, testable sans transport.

### Étape 3. Les tests

Voir la section suivante.

### Étape 4. La documentation

Ces modifications alignent le texte sur le code. Elles s'appliquent sans question et se citent dans la
description de PR.

- `docs/architecture.md` §5.8 : une ligne au catalogue, `scaleway`, « comptes de l'organisation et
  appartenance aux groupes », `auto`, lecture seule.
- `docs/architecture.md` §5.9 : « Quatre connecteurs » devient cinq, et un paragraphe sur `scaleway`.
- `CLAUDE.md:154` : « Les quatre connecteurs » devient cinq.
- `TODO.md:34` : la liste des connecteurs existants.

### Étape 5. Les gestes d'opérateur, après la première collecte

- Rattacher chaque groupe `<startup>-admin` à sa startup, une dizaine de gestes, presque tous à la main.
- Déclarer le compte propriétaire en compte de service.
- Rattacher à la main les deux comptes dont l'adresse n'est pas en `beta.gouv.fr`, si l'espace-membre ne
  les connaît pas.

## Tests

Peu de tests, mais des gros, au plus bas étage qui sait tenir chaque garantie. Les données sont
fictives : ce dépôt est public, aucune adresse ni aucun identifiant réel n'y entre.

**`src/connectors/scaleway.test.ts`, étage unitaire, cinq scénarios.**

1. **Une organisation ordinaire se relève entière.**
   - Données : un propriétaire, un membre dans `ngc-admin`, un membre verrouillé dans deux groupes, un
     membre sans groupe, le groupe géré `All Users` et un groupe qui ne contient que des applications.
   - Attendu : quatre comptes avec leurs adresses, l'information « verrouillé » sur le seul compte
     concerné, l'organisation et les groupes non gérés comme ressources, un accès à l'organisation par
     compte avec son rôle, un accès par appartenance, et `ok`.
2. **Une liste tronquée ne passe jamais pour complète.** Un total annoncé supérieur à ce que les pages
   rendent, puis une page vide avant le total, donnent `partial` sans rien perdre de ce qui a été lu.
3. **Un refus ne devient jamais une organisation vide.** Les comptes refusés donnent `failed`. Les groupes
   refusés donnent `partial` avec les seuls accès à l'organisation. Une liste de comptes vide donne
   `partial`.
4. **Une incohérence se signale sans tomber.** Un groupe qui cite un compte absent, un compte rendu deux
   fois, et la clé `locked` absente de tous les comptes donnent chacun une erreur unitaire.
5. **Une panne passagère se reprend une fois, un refus jamais.** Un 503 suivi d'une réponse donne deux
   appels et `ok`. Un 401 donne un seul appel et `failed`.

**`src/connectors/scaleway.contrat.test.ts`, étage de contrat, ignoré sans clé.** Il lit
`process.env` comme celui de MonServiceSécurisé et vérifie trois choses :

- les comptes portent `id`, `email`, `type` parmi `owner` et `member`, `locked` booléen, et au moins un
  `owner` ;
- les groupes portent `id`, `name`, `user_ids` tableau et `managed` booléen ;
- les deux listes portent `total_count`, et une clé fausse est refusée sans liste.

**Aucun test d'intégration ni de bout en bout.** L'écriture en base d'un `CollectResult` est déjà tenue
par le socle. Sans credential, Scaleway se résout à `none` dans le bout en bout.

## Hors périmètre

**Les services utilisés.** Deux routes existent, à éprouver par une sonde avant de décider.

- **La facturation**, `GET /billing/v2beta1/consumptions`, par organisation et par mois. Chaque ligne
  porte le projet, la catégorie, le produit, la ressource et le montant.
  - Elle demande `BillingReadOnly`, qui ouvre aussi les montants.
  - Elle dit ce qui a été facturé dans le mois. Un service créé mais rien facturé ce mois-là n'y
    apparaît pas.
- **La recherche de ressources**, `GET /search/v1alpha1/resources`, par organisation, filtrable par
  projet et par type, paginée par jeton. Chaque ressource porte son nom, son projet, son type et sa
  zone ou région, sur une soixantaine de types : serveurs, volumes, Kubernetes, bases, conteneurs et
  fonctions serverless, secrets, réseaux, TEM, DNS.
  - Les buckets Object Storage n'y figurent pas.
  - L'API est en alpha et absente de la documentation publique.
  - Le droit qu'elle demande n'est pas connu.
  - Sans total annoncé, son exhaustivité ne se prouve pas.

Dans les deux cas, un service n'est pas un accès. Sa place serait la page du connecteur (§5.3), rangée
par projet, les noms de projets désignant déjà les startups.

**Le retrait.** L'API sait sortir un compte d'un groupe (`POST /groups/{id}/remove-member`), le
verrouiller (`POST /users/{id}/lock`) et le supprimer (`DELETE /users/{id}`, qui efface ses clés et
garde le journal de ses actions).

- **Ces gestes demandent une clé API avec les droits nécessaires.**
- **Le propriétaire ne se supprime pas**, et une identité rapprochée par ressemblance ne produit jamais
  de retrait.

**La dernière connexion.** Elle est dans la même réponse (`last_login_at`) et n'est pas relevée.

## Risques et pièges

- **Le contenu d'un groupe n'est pas lu.** Un groupe dont on élargit les droits ne change rien à ce que
  l'outil montre.
- **Les groupes gérés ont une appartenance implicite.** Une politique posée un jour sur `All Users`
  donnerait des droits à tout le monde sans qu'aucun accès ne le dise. L'accès de chacun à
  l'organisation reste, lui, relevé.
- **La clé peut expirer ou perdre ses droits.** La collecte tombe alors en `failed`, rien ne se date
  comme disparu, et le runbook de lecture dit quoi vérifier.
- **Les URL de la console** pour un groupe ou un compte n'ont pas été vérifiées. À défaut, les ressources
  pointent vers les listes de la console.

## Vérification

- `pnpm verify`.
- `pnpm test:contrat` avec la clé.
- `pnpm sync` en local avec la même clé. Attendu, au 2026-11-24 : 19 comptes, un propriétaire, trois
  verrouillés, et autant de ressources de groupe que de groupes non gérés.
- Sur `/comptes-isoles`, un compte verrouillé qu'aucune personne ne réclame porte « État du compte :
  verrouillé ».
- `/verif` avant de déclarer terminé.

## Ce qui reste à vérifier

- Le statut que Scaleway rend sur une clé fausse, 401 ou 403, pour le test de contrat.
- Les URL de la console, pour les liens des ressources.
