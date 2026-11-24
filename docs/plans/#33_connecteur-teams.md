# Relever les membres de l'équipe Teams

> Plan d'implémentation, sans ticket. Aucune sonde n'a été lancée : le jeton n'existe pas encore. Le
> connecteur s'écrit depuis le code source du bot Teams de l'incubateur
> (`incubateur-ademe/teams-bot-incubateur`, `src/ports/http/account-manager.ts` et
> `src/features/access/snapshot.ts`), et se livre inactif jusqu'à ce que ses deux variables soient posées.

## Le besoin

- Lister les personnes qui ont accès à l'équipe Teams de l'incubateur.
- Voir leur rôle, et les invitations qui n'ont pas encore été acceptées.
- Prévoir la coupure de cet accès au départ d'une personne.

Aucun octroi dans ce lot, et aucun retrait automatique, bien que le bot sache les faire. Ni le compte `.ext@ademe.fr` d'une
personne, ni son état dans l'annuaire.

## Ce que le code du bot dit

- **Le bot est la brique que `docs/architecture.md` appelait `teams-auto`.** Il porte seul l'accès à
  Graph, sous l'identité d'un compte de service.
- **`GET /account-manager/snapshot`** rend l'équipe, ses canaux standards, ses membres, les invités qui
  n'ont pas accepté, les accès et un total de membres par équipe. Un jeton porteur l'ouvre, dont seule
  l'empreinte vit dans la configuration du bot.
- **Chaque réponse porte `schemaVersion`**, qui vaut 2, et que le bot incrémente à chaque rupture de
  forme.
- **Le relevé dit lui-même son état** : `ok`, `partial` ou `failed`, avec ses erreurs. Tout ce qui n'a
  pas pu être lu entièrement le rend non `ok`.
- **Un membre porte un rôle** `owner`, `member` ou `guest`, et un accès un état `present` ou `pending`.
- **Les canaux privés et partagés ne sont pas lus**, leurs membres étant illisibles sans une portée que
  le bot n'a pas.
- **Ni l'identifiant de connexion ni la dernière activité** ne sont rendus, pour la même raison.

## Décisions de conception

**Une seule route, une seule requête.** Le connecteur ne parle pas à Microsoft et ne détient aucun de
ses credentials.

**La clé du système reste `teams-o365`**, celle que le catalogue posait.

**La version se vérifie avant toute lecture.** Une autre version que 2 fait échouer la collecte, avec
les deux numéros dans le message. Conclure sur une forme inconnue daterait des départs.

**Les ressources.** L'équipe, intitulée `Équipe <nom>`. Les canaux standards que le bot rend ne
deviennent pas des ressources : un canal standard est ouvert à tous les membres de l'équipe et ne porte
aucun accès à lui.

**Les accès.** Chaque membre a un accès à l'équipe, sous le rôle que le bot rend. `owner` est l'un des
deux noms que le socle compte comme droit d'administration. Un accès `pending` porte le préfixe
`invite:`.

**Les comptes.** `externalId` vaut l'identifiant du compte dans l'annuaire. `handle` vaut la première
adresse, sinon le nom d'affichage, sinon l'identifiant. Le rapprochement se fait par l'adresse.

**L'état du bot se transmet.** `failed` reste un échec, avec les erreurs du bot. `partial` rend le
passage partiel, avec ses erreurs telles quelles.

**L'exhaustivité se prouve par le total annoncé.** Le nombre d'accès `present` rendus sur l'équipe se
compare au nombre de membres que le bot annonce, et un écart rend une erreur unitaire.

**Le retrait se déclare, à la main.** Chaque départ reçoit une étape « Retirer de l'équipe Teams », que
le compte soit relevé ou non. Sa marche à suivre rappelle que le compte reste dans l'annuaire. Le
retrait automatique passerait par `DELETE /account-manager/grants`, que le bot sert déjà : il attend
que la lecture ait tourné sur le vrai bot.

**Le jeton.** Création d'un appelant du bot avec les droits nécessaires. Deux variables facultatives,
`TEAMS_BOT_URL` et `TEAMS_BOT_TOKEN`. L'adresse est en https en production. Le credential
`teams-o365:bot` n'est pas nominatif.

**Ni `diagnose` ni lecture de `/health`.** La version et l'état arrivent déjà dans le relevé, et une
panne du bot fait échouer la lecture avec sa raison.

## Tests

- `src/connectors/teams.test.ts`, étage unitaire, sur un lecteur doublé : le relevé complet, les
  relevés illisibles ou d'une autre version, les relevés partiels ou démentis par leur total.
- `src/connectors/teams.contrat.test.ts`, étage de contrat : la version et la forme du relevé, et le
  refus d'un jeton inconnu. Il s'ignore sans jeton.

## Ce qui reste à vérifier

- **Tout ce qui touche au bot réel.** Le test de contrat n'a jamais tourné.
- **Un membre sans adresse ne se rattache pas seul.** Le bot ne rend une adresse que quand l'annuaire
  la lui donne, et un compte sans adresse arrive dans la file des comptes isolés.
- **Le total annoncé compte aussi une appartenance sans compte résolu**, que le bot signale déjà par
  une erreur. Le passage est alors partiel deux fois plutôt qu'une.
- **Le jeton d'appelant ouvre toutes les routes `/account-manager` du bot**, écritures comprises. Le
  connecteur n'en appelle qu'une.
