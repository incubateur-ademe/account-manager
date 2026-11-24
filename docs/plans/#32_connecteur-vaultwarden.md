# Relever les membres du coffre Vaultwarden

> Plan d'implémentation, sans ticket. Aucune sonde n'a été lancée : la clé n'existe pas encore. Le
> connecteur s'écrit depuis le code source du serveur, dans le fork que l'incubateur déploie
> (`incubateur-ademe/vaultwarden`, branche `deploy`, version 1.36.0), et se livre inactif jusqu'à ce que
> ses quatre variables soient posées.

## Le besoin

- Savoir qui a accès à l'organisation du coffre de mots de passe, et sous quel type.
- Prévoir la coupure de cet accès au départ d'une personne.

Aucun octroi dans ce lot. Ni collections, ni groupes, ni secrets, ni aucun élément du coffre.

## Ce que le code du serveur dit

- **L'API publique de Bitwarden n'est pas servie.** Vaultwarden n'en garde que ce qui sert au Directory
  Connector. La lecture passe donc par l'API du client, que rien ne documente ni ne versionne.
- **Une clé d'API personnelle s'échange contre un porteur**, par `POST /identity/connect/token` en
  `client_credentials`, portée `api`. L'échange exige un identifiant d'appareil.
- **`GET /api/organizations/<org>/users`** rend chaque membre avec son type et son statut. La route
  demande un gestionnaire, un administrateur ou un propriétaire.
- **La liste n'annonce aucun total.** Elle rend `continuationToken: null`.

## Décisions de conception

**Une seule route.** Une collecte coûte l'échange de la clé et une lecture.

**Une seule ressource**, l'organisation, au libellé fixe « Organisation Vaultwarden », avec l'adresse de
sa liste de membres.

**Les accès.**

- Chaque membre a un accès à l'organisation, sous son type : `owner`, `admin`, `manager`, `user`. Les
  deux premiers sont ceux que le socle compte comme droits d'administration.
- Un type inconnu n'est rangé sous aucun rôle. Le membre est écarté et le passage devient partiel :
  le ranger sous `user` pourrait cacher un droit d'administration.

**Les statuts d'un membre.** Invité ou accepté sans être confirmé, il ne déchiffre encore rien : son
accès porte le préfixe `invite:`. Révoqué, il reste relevé avec « État du compte : révoqué », une
information du compte et non un rôle, comme « verrouillé » chez Scaleway.

**La double authentification se relève**, en information du compte. Le coffre garde les secrets du
parc, et un compte qui s'y connecte sans second facteur est un fait de sécurité.

**Le retrait se déclare, à la main.** Chaque départ reçoit une étape « Retirer de l'organisation
Vaultwarden », que le compte soit relevé ou non : sans clé la collecte ne lit rien, et un compte ouvert
sous une adresse personnelle ne se rattache pas seul. Sa marche à suivre rappelle de renouveler les
secrets que la personne voyait, son retrait ne les changeant pas.

**L'identifiant d'appareil est fixe.** Vaultwarden envoie un courriel de nouvelle connexion à chaque
appareil neuf. Un identifiant constant ne le déclenche qu'une fois.

**La clé.** Création d'un compte dédié avec les droits nécessaires, et de sa clé d'API. Quatre variables
facultatives : `VAULTWARDEN_URL`, `VAULTWARDEN_CLIENT_ID`, `VAULTWARDEN_CLIENT_SECRET`,
`VAULTWARDEN_ORGANIZATION_ID`. L'adresse est en https en production. Le credential `vaultwarden:api`
n'est pas nominatif.

**Le contrat.** Clé `vaultwarden`, criticité `high`. `list` en `auto`, déclarée `fragile`. `revoke` en
`manual`, sans credential.

**Les statuts du run.**

- La lecture échoue, ou ne rend pas une liste : `failed`.
- La liste est vide, ou annonce une suite : `partial`.
- Un membre rendu deux fois, un type ou un statut inconnu : erreur unitaire.

## Tests

- `src/connectors/vaultwarden.test.ts`, étage unitaire, sur un lecteur doublé : le relevé complet, les
  refus et les incohérences, l'étape de retrait d'un départ.
- `src/connectors/vaultwarden.contrat.test.ts`, étage de contrat : l'échange de la clé et la forme de
  la liste. Il s'ignore sans clé.

## Hors périmètre

- **Les collections et les groupes.** Leur lecture demanderait un compte administrateur, et le nom
  d'une collection est chiffré : seul le mot de passe maître d'un membre le déchiffre.
- **Le retrait automatique.** Le serveur le permet à un administrateur.
- **Les comptes de l'instance hors de l'organisation.** Les lister demanderait le jeton du panneau
  d'administration, qui porte l'instance entière.

## Ce qui reste à vérifier

- **Tout ce qui touche à l'instance réelle.** Le test de contrat n'a jamais tourné, et l'API lue peut
  changer à chaque montée de version du serveur.
- **L'adresse de la liste des membres** vient de la forme connue des routes du coffre web, sans avoir
  été ouverte.
- **Rien ne prouve que la liste est complète**, sinon qu'elle n'annonce pas de suite.
