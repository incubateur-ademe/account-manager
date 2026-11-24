# Relever les comptes de l'instance Grafana

> Plan d'implémentation, sans ticket. Aucune sonde n'a été lancée : le jeton n'existe pas encore. Le
> connecteur s'écrit depuis la documentation de l'API de Grafana (v13.2, pages `api-legacy/org` et
> `api-legacy/team`), et se livre inactif jusqu'à ce que ses deux variables soient posées.

## Le besoin

- Lister les comptes qui ont accès à l'organisation de l'instance Grafana de l'incubateur.
- Voir leur rôle, et les équipes auxquelles ils appartiennent.
- Les lier à une startup, par leurs équipes.
- Prévoir la coupure de cet accès au départ d'une personne.

Aucun octroi dans ce lot, et aucun retrait automatique. Ni dossiers, ni tableaux de bord, ni comptes de
service de Grafana.

## Décisions de conception

**Trois routes, toutes de l'API d'organisation.**

- `GET /api/org/users` rend les comptes de l'organisation du jeton, en une réponse, sans pagination ni
  total.
- `GET /api/teams/search?perpage=100&page=n` rend les équipes, avec un `totalCount`.
- `GET /api/teams/:id/members` rend les membres d'une équipe. Une requête par équipe.

L'API d'administration de l'instance (`/api/users`, `/api/orgs`) est écartée : elle refuse les jetons de
compte de service et demande le mot de passe d'un administrateur de l'instance.

**Les ressources.** L'organisation, au libellé fixe « Organisation Grafana », sous la clé `org:<id>`. Chaque
équipe, intitulée `Équipe <nom>`, sous la clé `team:<id>`. Les deux préfixes séparent deux numérotations
qui se recouvrent. Une équipe sans membre reste une ressource.

**Les accès.**

- Chaque compte a un accès à l'organisation, sous le rôle que Grafana rend : `Editor`, `Viewer`, `None`.
- Le rôle `Admin` s'écrit `admin`, le nom sous lequel le socle compte un droit d'administration
  (`docs/architecture.md` §3.2).
- Chaque appartenance à une équipe est un accès à cette équipe, de rôle `member`. La documentation ne
  décrit aucun champ qui distingue un administrateur d'équipe.

**Les comptes.** `externalId` vaut l'identifiant numérique du compte, `handle` son login, `emails` son
adresse quand il en porte une. Le rapprochement se fait par l'adresse.

**« Désactivé » est une information du compte, pas un rôle**, comme « verrouillé » chez Scaleway. Le champ
`isDisabled` est rendu par Grafana sans que sa documentation le décrive : il est lu quand il est là, et
son absence n'écarte aucun compte.

**Le retrait se déclare, à la main.** Chaque départ reçoit une étape « Retirer de l'organisation
Grafana », que le compte soit relevé ou non : sans jeton la collecte ne lit rien, et un compte ouvert
sous une adresse personnelle ne se rattache pas seul. L'étape se partage avec Vaultwarden et Teams
(`src/connectors/retrait-manuel.ts`).

**L'adresse de l'instance se règle.** `GRAFANA_URL` vit en environnement, comme tout branchement
(ADR-0001), sans valeur par défaut, et le schéma exige https en production. C'est le premier connecteur
dont l'hôte n'est pas écrit dans le code.

**Les statuts du run.**

- La lecture des comptes échoue, ou ne rend pas une liste : `failed`.
- La liste des comptes est vide : `partial`, une organisation gardant toujours un administrateur.
- La lecture des équipes échoue, ou ne retrouve pas son total : `partial`, avec les accès à
  l'organisation.
- Les membres d'une équipe ne se lisent pas : `partial`, l'équipe restant une ressource.
- Un compte rendu deux fois, ou une équipe qui cite un compte absent de la liste : erreur unitaire.

**Le jeton.** Création d'un compte de service avec les droits nécessaires. Le credential `grafana:api`
est disponible quand `GRAFANA_URL` et `GRAFANA_TOKEN` le sont. Il n'est pas nominatif.

**Le transport se partage.** `src/connectors/lecture-distante.ts` porte ce que chaque connecteur en
lecture seule réécrivait : le délai, la reprise unique d'une lecture passagère, la raison d'un refus.
Les connecteurs existants ne sont pas repris.

## Tests

- `src/connectors/grafana.test.ts`, étage unitaire, sur un lecteur doublé : le relevé complet, la liste
  d'équipes tronquée, les refus, les incohérences, la reprise.
- `src/connectors/grafana.contrat.test.ts`, étage de contrat : la forme des trois réponses, et le refus
  d'un jeton inconnu. Il s'ignore sans jeton.

## Ce qui reste à vérifier

- **Tout ce qui touche à l'instance réelle.** Le test de contrat n'a jamais tourné.
- **La liste des comptes n'annonce aucun total.** Rien ne prouve qu'elle est complète, sinon qu'elle
  tient en une réponse.
- **Les administrateurs de l'instance entière** ne se distinguent pas des autres comptes : l'API
  d'organisation ne les désigne pas.
- **Les routes lues sont figées.** Grafana 13 les maintient sans plus les faire évoluer, au profit d'une
  nouvelle API sous `/apis`.
- **Une instance à plusieurs organisations** ne rendrait que celle du jeton.
