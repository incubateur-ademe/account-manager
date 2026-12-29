# Gestionnaire de Comptes de l'Incubateur ADEME

Dépôt : `incubateur-ademe-account-manager`.

Gestion du cycle de vie des accès pour l'incubateur ADEME. Environ 95 personnes
actives, 19 startups d'État, un mainteneur à temps partiel.

Ce document décrit la conception : ce que fait le produit, comment il établit son
périmètre, ses objets métier, et le contrat auquel tout connecteur se conforme. Il
fait référence en cas de doute. Les écrans et le déploiement sont hors périmètre.

---

## 0. Ce que fait le produit

**Donner et retirer des accès depuis un seul endroit, en gardant la trace de qui a
décidé quoi.** L'onboarding et l'offboarding sont les deux moments qui comptent.

Tout le reste est subordonné. Connaître l'état d'un système sert à agir dessus avec
justesse. La détection de comptes sans propriétaire est un effet de bord utile, elle
révèle un offboarding incomplet ou un compte créé à la main, mais elle ne justifie
pas le produit.

Conséquence sur la conception : **la valeur croît avec le nombre de systèmes
couverts, pas avec la finesse sur un seul.** Un outil qui traite deux systèmes sur
dix ne fait gagner aucun temps, l'opérateur ouvrant quand même huit consoles. Les
tiers `assisted` et `manual` sont donc des citoyens de première classe : un système
sans API apparaît dans le même écran, avec son runbook et sa trace d'exécution. Un
système coché à la main dans l'outil vaut mieux qu'un système absent de l'outil.

### Vocabulaire

**Collecte** : lire un système cible pour établir la liste des comptes et des accès
qui y existent réellement.

**Périmètre** : la liste des personnes que l'incubateur suit.

**Compte isolé** : un compte constaté qu'aucune identité du périmètre ne réclame.

**Écart** : une différence entre le collecté et ce que le périmètre justifie. Ce
n'est pas un objet stocké, c'est le résultat d'un calcul.

**Constat** : un écart jugé digne d'action, persisté et réconcilié à chaque collecte.

---

## 1. Forme générale

### 1.1 Une seule surface déployée

Une application Next.js, un PostgreSQL. La collecte est un point d'entrée en ligne de
commande (`src/cli/sync.ts`) lancé en conteneur ponctuel par l'ordonnanceur de la
plateforme.

Pas de worker permanent ni de file de messages **dans le socle**. Un connecteur qui
a besoin de limitation de débit ou de pagination longue décide pour lui-même.

Un ordonnanceur GitHub Actions est écarté : il se désactive après 60 jours
d'inactivité du dépôt, ce qui correspond au profil d'un outil sollicité deux fois par
an. Il mourrait pendant le creux de janvier à août, sans bruit.

### 1.2 Place de n8n

n8n sert au **dernier kilomètre** : notifier, créer un ticket, relancer, et
éventuellement porter des credentials. Il ne porte ni la collecte ni le calcul
d'écart, parce que ses workflows ne sont versionnés nulle part, donc ni testables, ni
auditables, ni reprenables. Une logique qui décide qui perd un accès n'a pas sa place
là.

### 1.3 Ce que le système ne fait pas

Tout ce que beta.gouv automatise derrière l'espace-membre est hors périmètre : leur
organisation GitHub, leur Mattermost, leurs boîtes en `beta.gouv.fr`, et le pipeline
d'offboarding qui les traite. Ces systèmes n'entrent pas au catalogue.

Aucun champ n'est nécessaire pour l'exprimer. Un système absent du catalogue n'est
pas traité, et un système présent sans capability `revoke` déclarée est observé sans
être touché. La déclaration des capabilities dit déjà tout.

**`espace-membre` est aussi un connecteur en lecture seule.** Il ne déclare que
`list` et remonte l'adresse `beta.gouv.fr` d'une personne avec son statut, qui
apparaissent dans sa fiche comme n'importe quel autre accès, à ceci près qu'aucune
action n'est proposée. C'est plus honnête qu'un écran qui ferait comme si cette boîte
n'existait pas, et plus sûr qu'un écran laissant croire qu'on peut la couper. Ce rôle
est distinct de l'ingestion du périmètre décrite en section 2.

### 1.4 Deux couches, deux lieux

| Couche | Où | Contenu | Changement |
|---|---|---|---|
| Le déclaré | git, YAML validé par un schéma | Périmètre transverse, catalogue des systèmes, seuils, dérogations permanentes, configuration des connecteurs | quelques fois par an |
| Le constaté | PostgreSQL | Ce que les connecteurs ont lu, et ce qu'un humain a décidé | tous les jours |

L'écart n'est pas une couche, c'est une fonction pure des deux autres.

Les dérogations temporaires vivent en base avec un `expiresAt` obligatoire, créées
depuis l'interface avec un événement d'audit nominatif. Une dérogation expirée
redevient mécaniquement un écart visible : c'est le mécanisme anti-pourrissement.
Seules les dérogations permanentes vivent en git.

Une dérogation vise un compte, par l'identifiant que son fournisseur lui donne, ou
quelqu'un, par son identifiant beta.gouv. Jamais le nom d'usage d'un compte : celui-ci se
renomme, et un nom abandonné est rendu à quelqu'un d'autre, si bien qu'une tolérance posée
dessus couvrirait un jour un compte que personne n'a admis. Elle ne s'étend ni de l'un à
l'autre : couvrir quelqu'un n'est pas couvrir ce qu'il détient, et l'inverse le serait
encore moins.

---

## 2. Le périmètre

### 2.1 Le pivot d'identité

Le pivot est le **`username` beta.gouv**. Il est en lecture seule dans le schéma de
l'espace-membre et aucun code ne le met à jour. L'`uuid` interne de leur API n'est pas
utilisé : aucun endpoint ne permet de le résoudre, c'est un identifiant sans porte
d'entrée.

Une exception, et une seule : l'identifiant fabriqué ici pour quelqu'un que
l'espace-membre ne connaît pas. Il ne sert de pivot à aucune source et n'engage
personne d'autre, mais une faute d'une lettre y empêche la collecte de retrouver la
personne le jour où elle apparaît en amont, et l'outil porte alors deux fiches pour une
seule personne. `Person.usernameFabricated` désigne ces identifiants : posé à la
création, éteint par la collecte le jour où elle adopte la fiche. Lui seul ouvre le
renommage, et la fusion vers la fiche qui porte déjà le bon identifiant. Un vrai
username beta.gouv reste en lecture seule, y compris sur une fiche locale.

### 2.2 Une collecte en un appel

**Le périmètre vient en entier de l'espace-membre**, qui sait désormais dire qui
relève d'un incubateur : une requête pour ses produits et leurs phases, une autre
pour ses membres, la voie de rattachement déjà tranchée. Le miroir public
`beta.gouv.fr` n'est plus interrogé : ses 24 heures de latence n'avaient pas leur
place là où se décide une coupure d'accès, et lui seul ignorait qu'une startup puisse
relever de plusieurs incubateurs.

**Une lecture de plus par personne rattachée à une équipe.** La liste scopée
n'associe aucune mission à ces personnes, puisque leurs missions ne portent aucun
produit de l'incubateur. Leur fiche complète est donc lue à part, sans quoi l'équipe
transverse n'aurait aucune échéance et ne sortirait jamais. La concurrence reste
bornée à huit : rien ne se gagne à aller plus vite qu'un traitement nocturne.

**Et cette lecture manquée ne s'écrit pas.** Quand la fiche complète ne répond pas, la
collecte ne retombe sur les missions de la liste scopée pour personne : l'échéance reste
inconnue et n'est pas réécrite, si bien que la dernière lue tient jusqu'au passage qui saura
relire. Le repli, lui, ne se trompait jamais dans les deux sens. Il rendait nul pour qui ne
relève que d'une équipe, dont la liste ne porte aucune mission, et l'échéance de la seule
voie startup pour qui relève des deux, ce qui la raccourcit quand la mission beta.gouv va
plus loin et en invente une quand la fiche n'en datait aucune. Les trois formes font couper
trop tôt, ou plus couper du tout.

Ce refus est le plus discret des trois : les deux autres laissent en base de quoi les
relire, une fiche retenue par sa dernière vue, un retour non daté par la disparition qu'il
efface, alors qu'une échéance non écrite ne se distingue par rien d'une échéance fraîche. Il
ne vit donc que dans la trace du passage, et il y nomme aussi celui qu'il n'a pas pu servir :
une fiche qui naît pendant la panne n'a rien à conserver, et reste sans échéance jusqu'au
passage qui saura lire la sienne.

**Une chute du périmètre ne fait disparaître personne.** Le périmètre arrivant en un
seul appel, une réponse tronquée mais valide ferait sortir tout le monde à la fois
sans qu'aucune erreur ne soit levée. Au-delà d'un cinquième perdu d'un coup, la
collecte ne date aucune disparition et se déclare partielle. Ce plancher complète la
règle générale : une collecte qui n'est pas `OK` ne pose jamais de `vanishedAt`.

**Ce plancher a deux déclencheurs, et il en a besoin.** Le premier compare la liste rendue ce
soir à l'effectif du dernier passage complet : il attrape la réponse tronquée, l'amont qui rend
d'un coup la moitié de ce qu'il rendait. Le second compare ce que la base tient pour présent,
comptes de service exclus, à ce qu'il en resterait après la datation du soir. Il attrape ce que
le premier ne peut pas voir : la résolution amont tourne avant qu'un passage sache s'il est
complet, donc une nuit dégradée fait naître des fiches que plus aucune liste ne réclame, sans que
le relevé en sache rien. Un relevé qui ne bouge pas, ou qui grossit, laissait alors passer une
datation de tout autre ampleur, sans refus, sans bandeau, et sans que personne n'ait eu quoi que
ce soit à examiner.

Même part maximale pour les deux, parce que c'est la même question posée sur deux mondes. Le
plancher refuse si l'un des deux refuse, et la trace dit lequel : les deux phrases ne s'échangent
pas, celle du relevé sur un refus venu de la base serait fausse sur ses deux nombres comme sur ce
qu'ils comparent. Le second a besoin d'un compte que la base peut lui refuser, et l'absence de
mesure n'est pas une absence de chute : le passage qui ne l'obtient pas ne conclut rien, se
dégrade, ne date personne, et laisse intacte la décision qui attendait.

**Ce plancher a une sortie nominative, et il en a besoin.** Les deux déclencheurs entretiennent
ce qu'ils refusent, mais pas par le même chemin. Du côté du relevé, la référence est l'effectif du
dernier passage complet et le refus dégrade le passage qui le prononce : le refus entretient sa
propre référence, et une chute réelle qui dure ne se dénouerait jamais seule. Du côté de la
population, la référence se corrigerait d'elle-même dès qu'une datation passe, et c'est
précisément la datation que le refus retient. Un opérateur peut autoriser un passage à dater
malgré elle, avec un motif, sous son nom, pour une fois.

La sortie s'offre quand le relevé n'a pas été renouvelé depuis assez de passages, et non quand le
même refus retombe à l'identique : le gel a cinq causes et une seule signature, et compter les
refus identiques ne verrait que la sienne. Ce compte-là ne s'interrompt pas faute de relevé, et
c'est le second déclencheur qui l'exige : il refuse sans en lire aucun, donc avant le premier
passage complet aussi, et se taire là refermerait la sortie exactement là où rien ne la
rouvrirait, son propre refus étant ce qui empêche ce premier passage complet d'arriver.

Elle ne lève que ce garde-fou, et elle ne lève rien qu'on n'ait mesuré : une décision se compare
à la chute qu'on a montrée à qui décidait, et si plus rien ne permet cette comparaison, elle est
écartée plutôt que suivie. Rien n'autorise à dater sur une lecture qui a manqué, la décision ne
se dépensant que sur un passage complet. Sur les systèmes cibles, dont la référence est un
décompte de lignes vivantes que la moindre datation corrige, elle lève quelle que soit l'ampleur :
ce garde-fou-là ne s'entretient pas lui-même, et il n'a donc pas la même sortie.

**Le plancher d'un système cible compte les ressources par les accès qu'elles portent.** Sa
référence est le nombre de ressources qui portent encore un accès vivant, et le relevé du soir
le nombre de ces mêmes ressources que la lecture rend encore. Ce qui n'a jamais porté d'accès,
un projet Scalingo ou une équipe vide, ne pèse sur aucun des deux plateaux et ne peut pas
masquer une chute réelle. Une équipe vidée le soir même reste rendue, donc comptée : seule une
ressource tenue pour vivante et absente de la réponse fait baisser le relevé.

**Le plancher des objets possédés a sa famille et son verrou.** Il compare les références
vivantes d'un système à celles que la lecture rend encore. Il ne date que les références, et
seulement quand le connecteur a rendu le champ.

**Une fiche qu'un passage sait ne pas avoir lue ne disparaît pas le soir même.** Une disparition
ordinaire se conclut d'un silence : la personne n'est plus dans la réponse, et rien ne la nomme.
Un refus de la source est autre chose, elle nomme la fiche qu'elle ne connaît pas, et en conclure
un départ serait conclure d'un aveu d'ignorance. Ces fiches sont donc retenues, et la borne est
celle du retour lue sur la dernière vue au lieu de la disparition : dès qu'un autre passage
complet est venu sans les rendre lisibles, l'angle mort a duré et la disparition se date.

Le sursis dure un passage et pas un de plus, et c'est ce qui le sépare d'une exemption : une
fiche réellement supprimée en amont garde son départ, avec un passage de retard, là où l'épargner
sans condition le lui retirerait pour toujours. Il ne peut pas non plus s'entretenir lui-même,
contrairement au plancher de chute : le passage qui retient détruit la condition de sa propre
retenue en devenant, à sa clôture, le dernier passage complet qui n'a pas rendu la fiche. Ce
qu'il a retenu se lit dans sa trace et sur la fiche de la personne, où se décide une coupure.

**Une lecture qui n'a pas répondu n'est pas un aveu.** Un refus nommé dit que la source ne
connaît pas la fiche ; une lecture qui lève ne dit rien, ni sa présence ni son absence. Elle ne
peut donc pas se transformer en départ au passage suivant : la fiche est retenue tant que la
lecture ne répond pas, sans borne, et cette retenue-là n'est pas une exemption parce qu'une
suppression en amont ne passe pas par ce chemin, elle nomme la fiche qu'elle a supprimée. Le
passage le dit dans sa trace, sur la fiche de la personne, et il dit depuis combien de passages
il le dit.

**Ce qui dégrade un passage est ce qu'il ne peut pas nommer.** Un élément de liste illisible sort
de la réponse sans qu'aucun identifiant ne le désigne : son absence ne se distingue d'un départ
par rien, et le passage doit alors refuser de conclure pour tout le monde. Une fiche complète
porte un nom, et se dégrader pour un nom qu'on connaît perdrait tous les vrais départs de la nuit
sans rien protéger. La règle vaut dans les deux sens, et l'erreur qu'elle évite est à chaque fois
celle qui coupe un accès à tort.

Une fiche retenue, quelle que soit la façon dont elle manque, compte dans l'effectif du relevé
que le passage laisse derrière lui. Compter n'est pas conclure : la retirer de ce nombre ferait
de la retenue elle-même la chute que le plancher refuse.

**Une collecte qui s'arrête doit se voir.** Sans elle, les échéances ne bougent plus
et les statuts restent au vert : les écrans continueraient d'affirmer un périmètre
gelé avec l'assurance d'un périmètre frais, ce qui est la panne la plus discrète de
ce système et la seule qui les fasse mentir tous à la fois. Passé deux fois la
période du traitement quotidien, ils cessent d'affirmer et le disent, sur le tableau
de bord comme sur la fiche d'une personne, où se décide une coupure.

### 2.3 Le rattachement à l'incubateur

Deux voies, mais ce n'est plus ce système qui les lit : l'espace-membre rend un
`attachment` par membre, calculé sur ses propres tables. Il continuera donc de
répondre juste le jour où une startup relèvera de plusieurs incubateurs, ce qu'un
filtre sur un identifiant unique ne saurait pas faire.

**Par produit**, quand une mission porte une startup de l'incubateur. La fin de
rattachement est le maximum des fins de ces missions, que l'API restreint déjà à
l'incubateur : retenir une mission menée ailleurs prolongerait les accès de plusieurs
mois après le départ réel.

**Par équipe.** Une personne rattachée ainsi n'a aucune mission sur un produit de
l'incubateur : sa fin de mission beta.gouv globale fait alors foi, et c'est sa fiche
complète qui la donne.

Le champ `attachment` retient `STARTUPS`, `DECLARED`, `BOTH` ou `NONE`. Il documente
la voie **constatée** par l'espace-membre, « aucune » comprise, et rien d'autre : on n'y
mélange pas du décidé. `LOCAL` portait un second sens sur cet axe et entrait en collision
avec `PersonSource.LOCAL`, qui dit d'où vient la fiche.

La liste transverse de `config/config.yaml` fait **autorité sur l'appartenance** : qui
y est déclaré reste dans l'incubateur même si l'espace-membre ne le rattache à aucune
équipe, sa fiche ne servant alors qu'à dater sa fin. L'en retirer est le geste qui
l'en sort. Une personne qui y figure sans avoir de fiche est signalée à chaque
collecte plutôt que d'être ignorée : c'est une faute de frappe ou une fiche à créer.

**L'appartenance à l'incubateur est calculée, jamais stockée**, au même titre que le
statut. Elle se lit dans cet ordre : une sortie forcée par un opérateur, puis une entrée
forcée, puis les rattachements en cours, collectés et manuels sans préséance entre eux,
puis rien. La liste transverse n'apparaît pas comme source distincte dans cet ordre : la
collecte la matérialise déjà en `attachment = DECLARED`, elle est donc lue sous sa forme
constatée, et il n'y a pas deux chemins à maintenir.

**Une seconde autorité existe désormais, et elle est assumée.** `ScopeOverride` dit
qu'un opérateur place quelqu'un dans l'incubateur, ou l'en sort, avec une raison
obligatoire et son nom. Le geste de sortie existe donc des deux côtés : retirer de
`scope.transverse` dans le YAML, poser une exclusion dans l'outil. Quand les deux se
contredisent, l'écran affiche la contradiction et nomme le geste manquant, plutôt que de
laisser la collecte nocturne rétablir en silence un rattachement qu'un opérateur a
explicitement retiré.

**Une surcharge dit l'appartenance, elle n'ordonne rien.** Elle ne date aucune
disparition, n'ouvre ni ne ferme aucun constat, ne rend aucune identité révocable ni non
révocable, et ne touche aucun système cible. La personne reste dans les listes et ses
comptes continuent d'être examinés. Sans cette règle, la sortie forcée deviendrait le
moyen le plus rapide de faire disparaître un écart gênant. Ce qui coupe des accès reste
le dossier de départ, avec son plan, sa confirmation et son journal.

**Ce qui ouvre un accès hors d'un dossier reste un plan.** Un geste hors dossier porte sa
justification nominative, son empreinte, sa confirmation et son journal, au même titre
qu'un plan d'arrivée. Il est refusé tant qu'un départ est ouvert sur la personne, à
l'ouverture du geste comme à l'écriture qui le confirme. Son modèle est posé en §3.4.

### 2.4 Comptes non humains

Bots, comptes de service, jetons d'intégration continue et clés d'API ne passent
**pas** par le modèle `Person`. Les y forcer obligerait à leur inventer des missions
et des dates de fin qui n'existent pas.

**`ServiceAccount`** porte `key`, `label`, `purpose`, un `ownerUsername` obligatoire,
le système auquel le compte appartient, et une revue périodique. Une revue en retard
est un constat au même titre qu'un accès expiré. Sans ce modèle, ces comptes
remonteraient comme sans propriétaire à chaque exécution, on s'habituerait au bruit et
le rapport perdrait sa valeur.

**Un compte machine peut naître d'une décision et mourir de lui-même.** Un jeton
restreint émis derrière le proxy porte un terme, posé au plus à cent quatre-vingts
jours, ce que vaut la périodicité de revue par défaut. Ce terme éteint la revue
périodique. Le proxy n'offre ni révocation ni introspection, donc il n'y a aucun geste
à demander à quiconque, ni avant le terme ni après. L'état de la fiche reste « À jour »
jusqu'au terme, puis passe à « Terme passé ». Ce que la fiche porte en plus se lit
en §3.2.

### 2.5 Personne absente de l'espace-membre

Toute personne ayant des accès doit y avoir une fiche. Un compte observé sans
personne en face est donc le plus souvent une **fiche manquante à créer**, pas un
accès à couper. Deux constats distincts, `UNREGISTERED` et `ORPHAN`, appellent des
actions opposées ; les confondre ferait couper l'accès de gens en poste.

Les personnes hors incubateur relèvent d'un traitement distinct, avec une date de fin
saisie localement.

---

## 3. Objets métier

### 3.1 Déclaré (configuration résolue à trois niveaux)

Un seul fichier, `config.yaml`, et trois sources qui le complètent : l'environnement sous
un nom préfixé `CONFIG_` dérivé du chemin, puis ce fichier, puis ce qui a été réglé depuis
l'outil. La dernière l'emporte, et l'écran de configuration dit laquelle a gagné. Les
garde-fous et le branchement n'y entrent jamais et restent en environnement seul, voir
[ADR-0001](adr/0001-configuration-a-trois-niveaux.md).

- `scope.incubator` : l'acronyme de l'incubateur, `ademe`
- `scope.transverse[]` : usernames de l'équipe transverse, qui font autorité sur
  l'appartenance à l'incubateur
- `scope.local[]` : personnes hors incubateur, avec leur échéance
- `startups.terminalPhases[]` : phases dans lesquelles une startup ne justifie plus
  d'accès
- `mail.domainsLostOnDeparture[]` : domaines des boîtes qu'un départ coupe, qui servent à
  prévenir qu'un lien de connexion partirait sur une adresse près de cesser de répondre
- `thresholds` : `graceDays`, `soonDays`, `staleDays`, `maxScopeDrop`,
  `collectStaleHours`
- `permanentDerogations[]` : `owner` et `reason` obligatoires
- `connectors.<clé>` : réglages propres à chaque connecteur, dont le connecteur visé
  décide la forme et qu'il valide lui-même. Une clé qu'aucun connecteur ne porte fait
  refuser le démarrage, et rien de secret n'y a sa place

Qui peut ouvrir l'outil n'est **pas** déclaré ici mais dans l'environnement, par
`OPERATORS` et `BREAK_GLASS_USERNAMES` : cela relève du déploiement, change sans
livraison de code, et n'a pas à être publié dans un dépôt lisible de tous.

### 3.2 Constaté (PostgreSQL)

**`Person`** : `username` (pivot), `usernameFabricated`, `fullname`, `primaryEmail`,
`communicationEmail`, `githubLogin`, `missionEnd`, `source`, `attachment`, `startups[]`,
`firstSeenAt`, `lastSeenAt`, `vanishedAt`, `returnedAt`.

`returnedAt` date la réapparition de quelqu'un que la collecte avait cessé de voir, et
c'est ce qui distingue un séjour du suivant : `firstSeenAt` ne bouge pas au retour d'une
personne, et une règle qui s'y fierait seule tiendrait un retour pour un séjour ininterrompu.
La clôture d'un départ ne dit rien de tel : une mission terminée reste dans le référentiel,
et solder un départ pendant que la fiche est encore là est le chemin normal.

**Une disparition qui n'a pas duré n'est pas un départ.** `returnedAt` ne se pose donc que si un
autre passage complet a constaté l'absence après celui qui l'a datée : une fiche revue au passage
qui suit celui où elle a manqué n'est pas revenue, elle n'est jamais partie. Sans cette borne, une
fiche que la source omet une nuit et rend le lendemain traverserait un départ puis un retour
entiers, sur des passages tous complets, et le faux séjour ainsi ouvert éteindrait le démenti
d'une action déclarée et lèverait une arrivée sans onboarding sur quelqu'un qui n'a pas bougé.

La référence est celle qui borne déjà la chute du périmètre, le dernier passage complet : un seul
relevé, trois garde-fous. Ce qui se compte est un passage et non un délai, la période du
traitement vivant dans l'orchestrateur et n'étant lisible d'aucun code d'ici, et une relance à la
main mettant deux passages à quelques minutes l'un de l'autre.

**Le prix est qu'une absence qu'aucun passage complet n'a traversée perd son retour, quelle que
soit sa durée**, le passage qui revoit la fiche étant aussi celui qui efface sa disparition. Ce
n'est pas un oubli mais le sens de la règle : avec une seule observation d'absence, rien ne
distingue le battement d'un départ, et l'outil refuse de deviner. L'erreur va dans le sens sûr,
un retour manqué laissant quelqu'un avec trop peu d'accès, ce qui se réclame tout seul, là où un
faux retour éteint sans bruit le constat d'une action déclarée. Le passage le dit dans sa trace,
avec la date de la disparition qu'il efface, seule à séparer le battement d'une nuit de l'absence
longue.

Le retour n'est pas soumis aux garde-fous de la disparition, et ce n'est pas une omission. Une
absence se conclut d'un silence, qu'un passage tronqué imite trait pour trait, d'où le statut du
run et le plancher de chute ; une présence se constate, et aucun passage tronqué n'invente
personne. Un retour se date donc sur n'importe quel passage, y compris dégradé, sinon il se
perdrait : le passage qui revoit une fiche est le dernier où son retour peut s'écrire.

`attachment` dit la voie constatée par l'espace-membre, « aucune » comprise. À quel titre
une personne appartient à l'incubateur ne s'y lit pas : cela se calcule, voir §2.3.

On persiste le minimum nécessaire au calcul : ce qui sert de clé, ce qui sert au
rapprochement, ce qui déclenche. Filtrage à l'ingestion, non négociable : `bio`,
`competences`, `domaine`, `legal_status` et `workplace_insee_code` sont jetés dans le
mapper. Un registre d'accès n'a aucun besoin de la biographie ni du statut légal des
gens, et les stocker constituerait un second fichier de personnel.

S'y ajoute ce qui sert à décider sans servir à calculer. Un connecteur peut remonter ce
qu'il sait d'un compte et qu'aucune ressource ni aucun accès ne dit, sous trois
conditions : la donnée est déjà rédigée pour être lue par un humain, le socle ne
l'interprète jamais, et rien de ce qui est un accès n'y entre. Elle se rend telle quelle,
et sa disparition suit celle du compte.

**`Startup`** : `ghid`, `name`, `incubatorGhid`, `currentPhase`, `phaseStart`, plus
les horodatages de constat. La phase dit si une startup est vivante ou terminée.

**`ExternalIdentity`** : un compte observé. `provider`, `externalId`, `idKind`,
`handle`, `personId` **nullable**, `serviceAccountId` nullable, `matchMethod`, plus
les horodatages. Unique sur `(provider, externalId)`.

`personId` nullable est le cœur du modèle : **une identité non rattachée est la
définition même de l'écart**. Elle ne se jette ni ne se force vers une personne.

`idKind` documente la qualité de l'ancre. Là où seul l'email existe, la fragilité est
déclarée plutôt que masquée.

Règle dure : une identité dont `matchMethod` vaut `HEURISTIC` ou `NONE` **ne peut
jamais produire une étape de révocation**. Elle alimente une file de rattachement, où
l'écran propose des détenteurs possibles, recalculés à chaque affichage et jamais
persistés : accepter une proposition est un geste d'opérateur, qui pose `DECLARED` et
rend donc le compte révocable.

**`Resource`** : `provider`, `externalId`, `label`, `url`, `parentId`. Les métadonnées
vivent ici et pas sur l'accès : une page partagée avec N personnes ne duplique pas son
titre N fois.

`parentId` porte la contenance, par une clé étrangère nullable vers la même table, sur un
seul niveau. Nul est le cas normal, et un connecteur qui ignore la notion n'a rien à
remplir. Un contenant est une ressource ordinaire, qui peut porter ses propres accès comme
l'organisation GitHub, ou n'en porter aucun comme un projet Scalingo. La suppression met
la colonne à nul plutôt que de cascader, faute de quoi effacer un regroupement qui n'ouvre
aucun droit effacerait tous les accès de ses contenues. La contenance se déclare par la
contenue et jamais par le contenant, `ObservedResource` gagnant un `parentExternalId`
facultatif.

La contenance n'ouvre ni ne coupe aucun droit. Elle n'entre dans aucun plan, aucune
empreinte, aucune étape. L'arbitrage et les deux autres rangements de ce qu'un connecteur
stocke vivent dans
[ADR-0002](adr/0002-trois-rangements-pour-ce-qu-un-connecteur-stocke.md).

**`AccessGrant`** : `externalIdentityId`, `resourceId`, `role`, `lastActivityAt`,
plus les horodatages. `vanishedAt` plutôt qu'une suppression : une colonne, et
l'historique est gratuit.

Le `role` porte la chaîne du système, telle qu'il la rend : les vocabulaires sont trop
différents pour être ramenés à une énumération sans perdre ce qui les sépare. Deux
conventions seulement s'y ajoutent, parce que le tableau de bord en compte les effets.
Le préfixe `invite:` désigne un accès en attente d'acceptation, qui n'ouvre encore rien
mais que rien ne referme non plus. Les valeurs `admin` et `owner` désignent un droit
d'administration. Règle dure : un connecteur qui remonte l'une de ces deux situations
sous un autre nom **rend le chiffre faux sans bruit**, puisque rien ne signale un compte
qu'on a cessé de compter. Remonter ou non ces situations reste son choix ; les nommer
autrement, non.

**`Reference`** : un objet possédé, ni accès ni révocable. Elle pointe vers le compte qui le
possède, nul quand aucun compte connu ne le porte, et non vers une fiche. Une ressource a au
plus une référence vivante par compte, et un changement de compte ou de destin date la
référence et en ouvre une neuve. `onOffboard` vaut `ARCHIVE`, `TRANSFER` ou `KEEP`, `KEEP` par
défaut, et le connecteur le fixe à chaque collecte. Une page créée par quelqu'un n'est pas un
accès ; les confondre fait proposer des suppressions absurdes.

**`SyncRun`** : `provider`, `capability`, `startedAt`, `finishedAt`, `status`,
`itemsSeen`, `error`. Une ligne par exécution. Le run **s'ouvre en échec** et n'est
promu qu'à la fin : un processus tué laisse une trace d'échec, pas un run vert.

**`ServiceAccount`** : `key`, `label`, `purpose`, `ownerUsername`, `provider`,
`reviewEveryDays`, `lastReviewedAt`, plus ce qu'un jeton émis ajoute, `fgpBlob`, `fgpTarget`,
`fgpScopes`, `expiresAt` et `issuedBy`. Aucune collecte n'écrit cette table. Une fiche naît
d'une déclaration d'opérateur ou de l'étape qui a émis le jeton, et le modèle est posé en §2.4.

Un jeton émis derrière le proxy à jetons restreints s'y range plutôt que dans une table à lui,
parce qu'il est déjà un compte machine, avec un détenteur et un objet. Une seconde table
redirait ces colonnes et couperait en deux l'écran des comptes de service. Le proxy n'offrant
aucune route d'introspection, cette ligne est le seul registre de ce qui a été émis.

**La clé client ne s'y stocke jamais.** Le blob seul est inerte, sa clé de déchiffrement se
dérivant du sel du serveur et d'une clé que rien n'écrit ici, et
[ADR-0001](adr/0001-configuration-a-trois-niveaux.md) a refusé de faire de cette base le coffre
des credentials du parc.

### 3.3 Décidé (PostgreSQL, immuable)

**`AccessCase`**, **`Plan`**, **`PlanStep`**, **`CaseParticipation`**, **`Finding`**,
**`Derogation`**, **`StartupAssignment`**, **`ResourceAssignment`**, **`ScopeOverride`**,
**`AuditEvent`**.

Un rattachement manuel à une startup ne vit pas dans `Person.startups`, que la collecte
réécrit sans condition à chaque passage : c'est un objet daté, avec son auteur, et il se
ferme au lieu de se supprimer. Une surcharge d'appartenance ne vit pas davantage sur
`Person` : ce serait mêler du décidé à une table de constaté.

Le rattachement d'une ressource à une startup suit la même règle, hors de `Resource`. Aucun
système lu ne dit à quelle startup appartient une application ou une équipe : un opérateur
le décide, sur des suggestions tirées du nom de la startup qu'il confirme. Un
contenant rattaché couvre ses contenus, y compris ceux que la collecte verra plus tard. Voir
ADR-0004.

Les champs d'une étape de plan sont **dénormalisés et figés à la création**. On
stocke la photo, pas une clé étrangère : ce qui a été approuvé doit rester lisible
tel quel dans deux ans. Les libellés de constat, à l'inverse, se recalculent à
l'affichage, puisqu'un constat décrit une situation présente et se réconcilie.

**`Plan.subject` est la seule relation du schéma en `Restrict`.** Elle porte la personne
que vise un plan sans dossier, et l'étape d'un tel plan est la seule trace d'un accès
qu'aucune collecte ne rendra. Une cascade l'effacerait avec la fiche pendant que l'accès,
lui, court jusqu'à son terme. `SetNull` ne vaut pas mieux, un geste sans sujet sortant du
calcul du départ. Supprimer une fiche qui en porte un est donc refusé par la base, et la
fusion déplace ces plans vers la cible avant de supprimer la source.

Le journal est en écriture seule, à rétention indéfinie, exportable. Son écriture est
sans attente avec capture d'erreur : une panne du journal ne doit jamais faire échouer
l'action métier, l'inverse n'étant pas vrai.

### 3.4 Le dossier et le plan

Un dossier porte un **genre** : l'arrivée, le départ, ou l'application d'un modèle libre.
Les trois partagent la même table. Une seconde aurait imposé deux écrans, deux machines à
états et deux façons de croire qu'une affaire est réglée, pour un mainteneur à temps partiel.

**Un dossier libre applique un modèle libre à une personne** (ADR-0006). Il fige la
référence et le nom du modèle, la startup quittée, la startup rejointe et les profils
choisis. Il fige aussi les accès de profil cochés, les périmètres saisis pour les étapes
d'entrée qui les laissent ouverts, et les accès à retirer. Rien n'est coché d'avance, et un
accès dont l'identité est rapprochée par heuristique ne se propose pas. La startup quittée y apporte ses étapes de sortie, la rejointe ses étapes d'entrée,
et chacune ses étapes neutres. Sans choix, ce sont les startups actuelles de la personne qui
complètent. Le modèle supprimé, le plan ne se recalcule plus ; celui qui court reste
exécutable jusqu'à sa péremption. Un dossier repris, dont le nouveau plan attend sa
confirmation, retient son modèle.

**Le départ passe avant un dossier libre.** Tant qu'un départ est ouvert, un dossier libre ne
s'ouvre pas, ne se confirme pas et ne s'exécute pas ; ses étapes se pointent encore à la main.
Un départ s'ouvre même si un dossier libre court, et son écran invite à annuler ce dernier.

**Une arrivée exige un modèle d'arrivée rempli.** Son ouverture est refusée tant que
l'incubateur n'y a déclaré aucune étape. Un départ s'ouvre dans tous les cas, et `/modeles`
signale le modèle vide.

**Les états admis dépendent du genre.** Un départ se soupçonne avant de se décider : il
passe par `WATCH`, qu'une collecte lèvera un jour toute seule, puis `CANDIDATE`, et devient
`CONFIRMED` quand son plan est confirmé, dans la même écriture. Une arrivée est une décision
et rien d'autre, elle naît confirmée et n'admet ni l'un ni l'autre. Un dossier libre aussi. Son état ne dit donc rien
de son plan, et les listes ajoutent « plan à confirmer » tant qu'un brouillon confirmable
attend. Un brouillon vide ne se confirme pas : la clôture du dossier le passe à `EXECUTED`
dans la même écriture, sans quoi le constat d'arrivée non préparée ne s'éteindrait jamais. La base ne sait pas poser d'état par défaut : un défaut de colonne que la règle
métier interdit n'attend que le premier `create` écrit un peu vite.

Un seul dossier vivant par personne **et par sens**, et un seul par personne et par modèle
libre. La lecture avant création ne suffit
pas, deux ouvertures simultanées la passant toutes les deux : un index unique partiel,
limité aux états vivants, tient chacun des deux invariants en base. La course s'y résout comme elle se
serait résolue une milliseconde plus tôt, en rendant le dossier gagnant. L'index est
partiel et non total, sans quoi une personne qui revient ne pourrait plus jamais ouvrir
de second dossier.

Un seul plan courant par dossier, tenu par le même dispositif et pour la même raison :
la reprise d'une ouverture interrompue compte les plans avant d'en calculer un, et deux
ouvertures simultanées comptent toutes les deux zéro. Un index unique partiel sur le
dossier, hors des états d'un plan écarté, garde le plan gagnant. Écarté et non ancien :
un plan annulé, périmé ou remplacé laisse la place à son successeur, sans quoi aucun
recalcul ne serait possible.

Vivant, et non unique : une personne qui revient dans l'incubateur ouvre un second
dossier d'arrivée, celui de son premier passage étant clos, et repartira sur un
troisième dossier. Ni l'arrivée ni le départ ne sont des événements qui n'arrivent
qu'une fois par personne, et un modèle de plan s'applique donc autant de fois qu'il y a
de dossiers.

**La date d'effet d'une arrivée est facultative.** L'ouverture la demande, et l'opérateur la
corrige tant que le dossier est ouvert. Sans elle, les étapes gardent l'ordre du plan et
n'ont pas d'échéance. Elle reste hors de l'empreinte, donc la corriger ne périme aucun plan.

**Un plan n'a pas toujours un dossier.** Un geste hors dossier ouvre un accès en cours de
mission, hors d'une arrivée et hors d'un départ. C'est un plan de genre `MANUAL_OP`, sans
`accessCaseId`, qui porte la personne visée dans `Plan.subjectId`, en relation `Restrict`.
Il porte aussi son intention gelée dans `Plan.intent`, le système visé, le scope, le terme
et la justification. Cette intention est à son recalcul d'empreinte ce que
`AccessCase.profileKeys` est à celui d'un dossier, une entrée figée dont l'empreinte
redécoule. Aucun modèle ne répond pour ce genre de plan, dont les étapes viennent du seul
connecteur visé. Il ouvre un accès et n'en coupe aucun, sous la même justification
nominative, la même confirmation et le même journal qu'un plan de dossier. Il est refusé
tant qu'un départ est ouvert sur la personne, un accès ouvert après la confirmation de ce
départ déplaçant l'empreinte de son plan et obligeant à le reprendre. Il se lit
sur la fiche de la personne qu'il vise, là où sa confirmation revalide déjà. Un brouillon
périmé ou dont l'empreinte a bougé y retire sa confirmation et renvoie à l'écran qui a posé
le geste, reposer le geste étant sa seule sortie. Confirmé, il s'y exécute et s'y pointe.
Quand l'exécution refuserait, ce qui la ferait refuser remplace le bouton de lancement.
Hors d'un départ ouvert, où rien ne s'y pointe, écarter ses étapes avec une raison reste la
sortie. Soldé, il s'y résume avec les termes des accès qu'il a ouverts. Voir
[ADR-0003](adr/0003-le-geste-hors-dossier-et-la-cle-d-engagement.md).

**Un plan est une suite d'étapes figées.** Il réunit quatre origines, dans cet ordre : le
modèle de l'incubateur, les modèles des profils du dossier, rangés par clé, ceux des
startups de la personne, puis ce que les connecteurs proposent. Le réglage qui autorise les
startups à compléter se pose modèle par modèle et ne porte pas sur les profils. Le type de
plan choisit le sens de l'intent, `grant` pour une arrivée et `revoke` pour un départ, et
chaque connecteur répond selon le tier que ses credentials lui donnent ce jour-là.

Un dossier libre n'appelle jamais `plan`, qui rendrait le retrait total d'un départ ou
l'accès de base d'une arrivée. Aux étapes déclarées, il ajoute les accès de ses étapes
d'entrée et ceux des profils cochés, par `planifierOctroi`, puis les retraits choisis, par
`planifierRetrait`. Un connecteur qui n'expose pas `planifierRetrait`, ou qui ne propose
rien pour l'accès, laisse une étape manuelle qui nomme le compte, la ressource et le rôle.

**Une étape de modèle porte son sens** (ADR-0006) : elle ouvre un accès, en retire un, ou
ne fait ni l'un ni l'autre. Elle prend par défaut le sens de son modèle, et devient dans le
plan une étape `grant`, `revoke` ou `neutral`. Le pointage et les constats lisent ce sens
sur l'étape, jamais sur le dossier : une arrivée peut retirer un accès. Une étape `neutral`
se déclare faite ou en échec, un opérateur peut aussi l'écarter, et ni « déjà présent » ni
« déjà absent » ne s'y pointe.

**Une étape de modèle porte quatre consignes facultatives** (ADR-0005). Le délai compte des
jours calendaires avant ou après la date d'effet du dossier. Il trie les étapes et signale
les retards à l'affichage, et une étape se pointe avant comme après son jour. Le
responsable nomme une fonction en texte libre, et `expectedActor` décide seul qui peut
pointer. La nature distingue un geste, une notification et une vérification. Ces trois-là
se figent dans les paramètres de l'étape, donc dans l'empreinte. « Remplacée par » marque
une étape temporaire, reste sur le modèle et alimente la liste des étapes à automatiser.

**Un départ lit trois sources et non une.** Les connecteurs y reçoivent les accès que la
collecte a constatés, les engagements ouverts, que le socle retrouve sur les étapes de plan
qui les ont ouverts, et les objets possédés dont le destin appelle un geste. La règle de lecture est que le dernier geste soldé gagne, une
coupure fermant sous sa clé tout ce qui la précède et rien de ce qui la suit. Une
différence d'ensembles entre clés ouvertes et clés fermées dirait fermé un accès ouvert,
repris, puis rouvert. Un engagement dont le terme est passé ne ressort pas ouvert, son
échéance l'ayant déjà repris, et c'est le seul mécanisme de reprise quand le système
émetteur n'offre aucune révocation. La liste des connecteurs interrogés au départ ne se
limite donc plus aux systèmes où la personne a un compte constaté. Un connecteur dont le
contrat porte `departSansCompte` est interrogé à chaque départ : sans credential la collecte
ne lit rien, et un compte ouvert sous une adresse personnelle ne se rattache pas seul.
Grafana, Vaultwarden, Teams et Scaleway le portent, pour un retrait à la main. Une tolérance
qui couvre tous les comptes relevés d'un système en écarte toujours l'étape.

L'assemblage est **déterministe**, sinon l'empreinte changerait d'un calcul à l'autre
sans que rien n'ait bougé. Le premier arrivé gagne et garde sa place, donc l'incubateur
prime. Le dédoublonnage suit une règle unique pour les quatre origines, sur la clé
d'idempotence. Ce qui est écarté **se dit, avec sa raison** : retirer sans bruit une
étape que quelqu'un a pris la peine de déclarer serait la panne muette que ce produit
existe pour éviter.

Le **rang de lecture** est figé dans l'étape au même titre que son libellé. Il se
départage, faute de quoi deux étapes de même rang changeraient d'ordre d'un affichage à
l'autre sous une liste numérotée.

**L'empreinte ne porte que ce qui engage** : le système visé, la capacité, l'action, la
clé d'idempotence, les paramètres, l'acteur attendu et le contrôleur. Ni les libellés, ni
l'ordre. Les deux derniers y sont parce qu'une étape confiée à la personne concernée
n'est pas la même étape que la même confiée à un opérateur, et qu'un second regard
retiré change ce qu'on approuve. Elle répond à une
seule question, celle de savoir si ce qu'on s'apprête à exécuter est encore ce qui a été
approuvé, une collecte ayant pu passer entre les deux. Un plan cesse d'être valide de
deux façons qu'il ne faut pas confondre : il **périme** par le temps, ce qui a été
constaté devenant trop vieux pour qu'on agisse dessus sans regarder à nouveau, et il
devient **obsolète** par le contenu, le plan recalculé ne disant plus la même chose.
L'empreinte est recalculée au démarrage de l'exécution, pas seulement à la confirmation.

**Un plan de dossier confirmé, puis périmé ou obsolète, se reprend** (ADR-0005). La reprise
calcule un nouveau brouillon, qui se confirme avant toute exécution, et l'ancien plan est
écarté. Les étapes de modèle déjà soldées et inchangées sont reportées avec l'auteur et la
date de leur pointage. Une étape de modèle modifiée depuis revient à faire. Les étapes de
connecteur repartent de la dernière collecte, sauf un octroi à clé d'engagement. Aucune
collecte ne montre ce qu'il a ouvert, et le représenter émettrait un second jeton. Il est
donc reporté avec son état et son terme, tant que ce terme n'est pas passé. Un dossier dont
un plan a été confirmé ne s'annule plus, même après une reprise.

**Une dérogation entre dans le calcul, et l'instant où elle se juge est celui de la
confirmation.** Un système dont toutes les identités révocables sont couvertes ne produit
pas d'étape, et celle qui est écartée se dit avec sa raison plutôt que de disparaître.
Comme l'empreinte se recalcule au démarrage de l'exécution, une tolérance posée, levée ou
expirée depuis la confirmation déplacerait ce qui a été approuvé et obligerait à reprendre
le plan, puis à le confirmer une seconde fois. Le calcul rejoue
donc les tolérances telles qu'elles étaient à l'instant de la confirmation, que le plan
porte déjà. Un plan confirmé garde la liste des comptes, des accès et des objets possédés que
son calcul a lus. Au lancement, un élément de cette liste que la collecte a vu disparaître
depuis reste au plan, et c'est au précheck, ou à qui pointe une étape manuelle, de le constater déjà
absent. Un compte rattaché sans ressemblance apparu depuis entre au calcul, et rend le plan
obsolète s'il change ce qu'il faut couper. Un objet possédé apparu depuis y entre de même.

**Une permanente échappe à ce gel, et c'est la décision.** Déclarée en git, elle n'a pas de
date, donc l'instant de la confirmation ne la rejoue pas et la politique en vigueur
l'emporte sur le plan approuvé. Une permanente livrée ou retirée depuis la confirmation
déplace l'empreinte, et le plan refuse de partir. Le refus nomme alors ce qui reste à
faire, recalculer le plan puis le confirmer, et l'écran du dossier dit la même phrase. La
figer ferait couper un accès que la politique vient d'admettre.

**Une étape d'octroi porte une clé d'engagement si et seulement si ce qu'elle ouvre ne
reparaîtra dans aucun `CollectResult` du connecteur qui l'a émise.** Sans clé, le départ
retrouve l'accès par la collecte. Avec clé, il le retrouve par l'étape qui l'a ouvert, et
il n'existe pas d'autre trace. La frontière est par action et non par système. Scalingo
tombe des deux côtés à lui seul, sa collecte relisant une invitation de collaborateur et
ne listant jamais un jeton émis. Le connecteur seul sait de quel côté une action tombe,
parce que lui seul sait ce que son propre relevé rend. Le socle transporte la clé, la
stocke et la compare à elle-même, sans jamais l'interpréter. Les deux fautes sont
symétriques. Une clé de trop fait proposer deux coupures pour le même accès au départ,
sous deux clés d'idempotence que le dédoublonnage ne rapproche pas. Une clé qui manque
laisse un accès que plus rien ne nomme. Deux engagements peuvent vivre sous la même clé,
une émission n'étant pas idempotente, et c'est au connecteur émetteur de les distinguer
dans les étapes de reprise qu'il en tire. Voir
[ADR-0003](adr/0003-le-geste-hors-dossier-et-la-cle-d-engagement.md).

**L'état d'un plan se déduit de ses étapes** et ne se pose jamais à la main. Pointer une
étape reste une déclaration humaine et non une exécution : l'outil ne touche aucun
système à ce moment-là, et le dire à l'écran évite qu'une case cochée passe pour un accès
coupé.

**Une écriture d'étape dit deux choses de nature différente**, et elles ne s'écrivent pas
sous le même régime. Ce que le geste constate, l'état, la tentative, sa date et sa cause
d'échec, est un fait accompli : quand la boucle d'exécution l'écrit, le connecteur a déjà
agi sur le système visé, et cette moitié s'écrit donc sans condition. Un accès ouvert ou
coupé sans que rien ne l'enregistre est plus grave que n'importe quel conflit d'écriture.

Ce que le contrôle juge, l'attente d'un second regard sur ce qui a été déclaré et le nom
de qui l'a déclaré, porte au contraire sur une déclaration précise : cette moitié ne
s'écrit que si la déclaration lue est encore celle qui est en base. Entre la lecture d'un
passage et son écriture, les connecteurs ont été interrogés, ce qui laisse tout le temps
à un contrôleur de trancher, et écrire sans regarder effacerait son avis en silence.

Sur conflit, l'attente d'un second regard **se repose malgré tout** tant qu'aucun avis
n'a été signé. Y renoncer solderait une étape que le plan approuvé confiait à un autre
regard sans qu'aucun regard ait eu lieu, et plus rien ne pourrait l'ouvrir, un verdict
n'étant recevable que sur une étape qui l'attend. Un avis signé, lui, reste en place : le
geste s'écrit seul et le conflit se journalise.

### 3.5 Reconstructibilité

Tout est reconstructible en rejouant les connecteurs, sauf le journal, les dérogations,
l'état décidé, la configuration réglée depuis l'outil et ce qu'une émission de jeton
restreint a produit. Le périmètre de sauvegarde critique compte donc cinq familles.

**La cinquième ne se rattrape nulle part.** Émettre un jeton restreint derrière le
proxy produit deux moitiés, une clé qui se remet à son détenteur et un blob chiffré
qui se garde. Le blob vit dans la fiche du compte de service. Le journal ne le porte
pas, étant en écriture seule et à rétention indéfinie. Aucune collecte ne le rend,
aucun rejeu ne le refabrique, et le proxy n'offre aucune route d'introspection. Le
réémettre fabrique un second jeton, le précédent vivant jusqu'à son terme sans que
rien ne le révoque. Un dump perdu emporte donc le seul registre de ce qui a été émis,
et plus rien ne dit qu'un jeton vit, ni pour qui, ni jusqu'à quand. Quand l'écriture
de la fiche échoue, le blob remonte à l'écran d'exécution avec la clé, et cet écran en
porte alors la seule copie.

**La configuration y est entrée le jour où elle a cessé de vivre en git seul.** Ce que
`git log` donnait gratuitement, le journal le donne maintenant : chaque réglage y laisse
une trace nominative, écrite avant l'écriture. Mais un dump perdu emporte des réglages
qu'aucune collecte ne redevinera, là où le fichier, lui, se retrouvait dans son dépôt.

**Ce qu'un opérateur attribue relève de l'état décidé**, et se rejoue depuis le
journal. Rattacher un compte à quelqu'un, l'en détacher, nommer une personne que
l'espace-membre ne connaît pas, corriger l'identifiant qu'on lui a fabriqué, fusionner
sa fiche avec celle qui porte le bon, la rattacher à une startup pour un temps donné,
forcer ou retirer son appartenance à l'incubateur, rattacher une ressource à une startup :
aucune collecte ne redevinera ces gestes, mais
chacun y laisse une trace nominative qui suffit à les reconstituer. C'est ce qui
dispense de les déclarer dans le YAML : la politique dit les règles, la base porte
les faits et les décisions, et le journal garantit qu'on peut les retrouver.

**Nommer un compte et construire une identité ne s'équivalent pas.** Attribuer un
premier compte à une fiche, c'est mettre un nom sur ce qui a été observé. Lui en
rattacher un second, alors que rien dans les sources ne relie les deux, c'est
affirmer qu'ils appartiennent à la même personne, et une révocation les coupera tous
les deux. Le second geste se confirme explicitement ; le premier non.

Une fiche créée ainsi n'a **pas d'échéance** tant qu'aucun rattachement daté ne lui en
donne une : elle n'existe que par son compte et vit tant qu'il est observé. Lui en
inventer une reviendrait à prétendre savoir ce qu'aucune source ne dit. Un rattachement
manuel à une startup, lui, porte obligatoirement une date de fin : c'est une décision,
elle est bornée par elle-même, et la fiche a alors une échéance qui n'a rien d'inventé.
La collecte du périmètre ne fait donc disparaître une fiche locale ni tant qu'une de ses
identités est vue, ni tant qu'un de ses rattachements court. Une personne venue de
l'espace-membre qui en sort, elle, continue de lever `SCOPE_EXIT`.

---

## 4. Statuts et constats

### 4.1 Le statut d'une personne

Calculé, jamais stocké, à partir de l'**échéance effective** et de la présence au
référentiel. L'échéance effective est la plus lointaine entre la fin de mission que
l'amont donne et les rattachements manuels en cours. Un rattachement court ne rogne donc
jamais une mission longue, et prolonger un accès est permis, tracé et daté, mais se voit
partout où le statut se lit. Rien n'est écrit dans `Person.missionEnd`, qui reste ce que
l'amont a dit la dernière fois qu'on a su le lire, voir §2.2.

| Statut | Signification |
|---|---|
| `SORTI` | A quitté le référentiel amont, sans preuve de traitement |
| `A_TRAITER` | Échéance dépassée au-delà du délai de grâce |
| `EN_SURSIS` | Échéance dépassée, encore dans le délai de grâce |
| `BIENTOT` | Échéance dans la fenêtre d'anticipation |
| `ACTIF` | Échéance lointaine |
| `SANS_ECHEANCE` | Aucune date de fin connue |
| `ANCIEN` | Échéance dépassée depuis plus de `staleDays` |

Trois règles portent l'essentiel.

**La fin de mission est inclusive** : c'est le dernier jour travaillé. Couper ce
jour-là priverait la personne de sa dernière journée.

**Le délai de grâce absorbe un renouvellement signé en retard.** Une date de fin est
un jalon contractuel, saisi à la main et souvent après coup, pas un départ. Un
offboarding déclenché à tort coûte infiniment plus cher qu'une semaine d'accès en
trop.

**`SORTI` prime sur toute échéance.** Le référentiel amont retire de ses équipes les
membres dont la mission est finie : la personne disparaît de la source au moment
précis où il faut agir. La masquer serait la perdre de vue.

**`ANCIEN` sépare l'historique de l'action.** Sans lui, une mission close il y a
trois ans se retrouve au même rang qu'une close la semaine dernière, et une liste où
tout est urgent ne signale plus rien.

### 4.2 Les constats

Persistés, et **réconciliés à chaque collecte** : ceux qui ne se vérifient plus se
ferment seuls. Un constat qu'il faut clore à la main pour une situation déjà résolue
devient du bruit, et le bruit fait ignorer le reste.

**Clore à la main sert à l'inverse** : dire qu'une situation qui dure a été traitée.
Une personne sortie du référentiel le reste, son constat reviendrait donc à chaque
collecte jusqu'à noyer la file. La clôture exige une raison, retient le nom de son
auteur, et la réconciliation ne rouvre plus ce constat tant que la situation dure.
Le verrou se lève dès qu'elle cesse d'être constatée, sans quoi un épisode ultérieur
ne serait plus jamais signalé et le silence ressemblerait à une absence d'écart.

Aucun constat ne se ferme selon le métier de la personne. L'outil ne tient aucune donnée
de métier (§3.2), et le cas d'une personne qui suit des startups sans y travailler se règle
par la liste transverse ou par cette clôture.

`SCOPE_EXIT`, gravité haute : quelqu'un que plus aucune source ne réclame. C'est le
constat le plus important, parce que rien d'autre ne le signalerait.

`INACTIVE_STARTUP`, gravité moyenne : toutes les startups d'une personne, collectées
comme rattachées à la main, sont dans une phase terminale, alors que son échéance court
encore. Elle ne travaille donc plus sur rien au sein de l'incubateur.

Trois garde-fous. Le constat épargne qui tient son appartenance d'une équipe (`DECLARED`,
`BOTH`) : son titre ne dépend d'aucune startup, le lui opposer serait un contresens. Il
ne se lève **pas** sur une échéance effective déjà passée, où elle dit la même chose et
la dit mieux ; la comparaison tronque au jour de Paris, si bien que le dernier jour travaillé
compte encore comme travaillé. Et une **phase inconnue interdit de conclure** : on ne
propose pas une coupure sur une supposition.

`OVERDUE_MANUAL_ACTION`, gravité haute : une étape a été pointée comme faite, et la
collecte dit le contraire. Le sens de l'étape décide de ce qui la dément : pour une
sortie, le compte est toujours là quand le système a été relu ; pour une entrée, il n'y
est toujours pas. Un retrait qui vise un seul accès se compare à la
ressource et au rôle visés, le compte pouvant rester présent ailleurs. Un autre rôle apparu sur
cette ressource après le geste le dément aussi, l'accès n'ayant été que rétrogradé. Un départ dont
chaque étape coupe une seule ressource se compare aussi à cette ressource. Une étape neutre n'est jamais démentie. Une case cochée vaut parole,
pas preuve, et c'est la collecte qui tranche. C'est le seul constat qui naisse d'une déclaration humaine plutôt que d'un écart
entre le collecté et le périmètre.

**Une parole n'est opposable que tant que ce qu'elle a produit est censé durer.** Un
mouvement de sens opposé exécuté depuis l'éteint, quoi qu'il arrive par ailleurs : ce
qu'elle avait produit a été défait à bon droit, et sans cette borne chaque arrivée soldée
se ferait démentir par le premier départ correctement traité. Une étape d'un modèle libre
ne l'éteint que si l'accès qu'elle donne suffit à expliquer tous ceux que la collecte
retrouve sur la ressource retirée : une place dans une équipe explique un membre de
l'organisation, pas un administrateur.

Le retour de la personne l'éteint aussi, mais seulement une fois retombé le dossier dont
elle vient. Un dossier vivant est le dernier de son sens, l'index unique partiel le
garantit, donc ce qu'il demande n'a pas cessé d'être attendu : éteindre sur la seule date
de retour rendrait muet pour toujours le démenti d'un départ encore en cours, c'est-à-dire
le cas même que ce constat existe pour porter. C'est aussi ce qui protège d'une fiche qui
saute une collecte et revient, laquelle date un retour sans que personne n'ait rien
décidé.

Le retour, et **jamais la première vue** : la date de création d'une fiche ne dit pas
qu'un séjour a recommencé, elle dit quand la fiche est née, et une fusion déplace les
dossiers d'une fiche fabriquée vers la vraie, plus jeune qu'eux. La lire ici ferait taire
tout ce que la fiche source avait déclaré.

Sans ces bornes, une étape restait confrontée à la collecte indéfiniment : un retrait
soldé en janvier se faisait démentir par le compte que le retour de juin rouvre à bon
droit, le constat se réconciliait à la sortie suivante, et revenait à l'entrée d'après.
Un contrôle qui crie au loup sur des gestes corrects finit par ne plus être lu, et le
vrai cas se noie avec lui.

`EXPIRED_GRANT`, gravité de l'étape : un accès accordé jusqu'à une date est toujours
constaté après elle. Rien ne reprend de lui-même un accès à terme, sauf un jeton émis, qui
meurt à son terme et ne paraît dans aucun relevé : les étapes porteuses d'une clé
d'engagement n'entrent donc pas dans ce constat. Un octroi soldé et échu se signale quand la
personne tient encore au moins ce qu'il accordait, et qu'aucune décision au moins aussi
récente sur la même ressource n'accorde au moins autant, encore en cours ou elle-même tenue
au-delà de son terme, la décision étant la confirmation du plan. Un accès reconduit, à un rôle égal ou plus élevé,
n'est donc pas échu, un octroi plus bas et plus récent ne couvre pas un accès plus élevé, une
suite de reconductions ne lève qu'un constat, sur la dernière, et un octroi sur une autre
application n'en reconduit aucun. Le connecteur dit ce que la collecte relève
quand l'octroi est tenu, la ressource et les rôles qui accordent au moins autant
(`accesDeLOctroi`) ; sans lui, le système se juge sur le rôle de l'étape seul, et quand plus
aucune ressource collectée ne porte ce nom, sur ses rôles dans tout le système. Seul un compte rattaché sans ressemblance tient
un accès, ce constat demandant une coupure, et le système doit avoir été relu après le
terme. Le constat se ferme seul quand l'accès cesse d'être constaté, et l'écran nomme
l'étape d'octroi et son terme, le constat ne portant aucun compte.

Poser ou retirer un rattachement manuel ne lève ni ne ferme ce constat sur le champ, et
c'est délibéré : il dépend des phases de toutes les startups et d'une date qui passe
toute seule. Le recalculer dans le geste créerait une seconde vérité, et resterait
incomplet le jour où un rattachement expire sans que personne n'ait cliqué.

Les gestes offerts sur un constat sont ceux qui existent déjà, atteignables là où la
consigne est lue. Aucun ne coupe un accès hors d'un dossier, et aucun ne ferme
le constat en passant : la clôture reste un geste séparé, avec sa raison et le nom de son
auteur.

---

## 5. Contrat de connecteur

### 5.1 Le tier est une résolution, pas une constante

Le tier d'automatisation est une propriété du triplet **(système, opération,
credential disponible)**. Le connecteur déclare ce qu'il sait faire et sous quelle
condition ; le tier effectif est résolu au démarrage selon les credentials présents.

```ts
type Capability = "list" | "grant" | "revoke" | "verify" | "reference";
type Tier = "auto" | "assisted" | "manual" | "none";

interface CredentialRef {
  id: string;
  source: "env" | "fgp";
  scopeNote: string;      // portée réelle, en clair
  nominative: boolean;    // lié à une personne physique ?
}

interface CapabilityDecl {
  requires: readonly string[];   // vide = inconditionnel, cas du chemin manuel
  tier: Exclude<Tier, "none">;   // "none" ne se déclare pas, il se constate
  reversibleForDays?: number;
  slaHours?: number;
  fragile?: boolean;
  runbook?: string;
}
```

Résolution au démarrage : pour chaque capability, la première déclaration dont tous
les credentials répondent donne le tier effectif. Si aucune ne répond, la capability
tombe à `none`, en portant le runbook de la meilleure voie déclarée, et celui du contrat
à défaut.

**Lire la propriété est une capacité déclarée, distincte de lire les accès.** `reference`
dit qu'un système sait rendre les objets qu'une personne possède, là où `list` rend ceux
auxquels elle accède. Un système qui ne la déclare pas la résout à `none`, comme `verify`
aujourd'hui.

`reference` dit aussi la nature d'une étape. Une étape `capability: "reference"` porte un
geste sur un objet possédé, archiver ou transférer, et n'est ni un octroi ni une coupure.

Le jour où un credential expire, le connecteur dégrade proprement, le plan l'affiche
avec la raison, et le runbook prend le relais. Il ne plante pas, et surtout il ne
conclut pas faussement qu'il n'y a aucun accès.

**Le plan affiche toujours le tier effectif et ce qui manque pour faire mieux, jamais
le tier théorique.** Le runbook est requis même sur les capabilities `auto` : un
chemin automatique qui tombe redevient un chemin manuel.

Un connecteur `none` produit quand même un `SyncRun`, avec un statut non vérifiable
et sa date de dernière revue. Un système absent des exécutions serait indiscernable
d'un système sans écart.

### 5.2 Comptes rattachés, comptes isolés

Le socle ne connaît qu'un type de compte : celui qui devrait correspondre à une
identité du périmètre. Un compte qu'aucune n'en réclame est **isolé**, ce qui n'est
pas une catégorie déclarée mais l'état d'un compte constaté. Le cas d'usage direct
est le siège payé pour personne.

### 5.3 Fonctionnalités propres à un connecteur

Un connecteur peut porter des fonctionnalités hors socle, avec leur propre écran, qui
ne passent ni par `Person` ni par `AccessGrant`. La gestion des invités Notion en est
une : ils ne sont jamais rattachés à une personne du périmètre, puisqu'un membre
interne n'a pas d'accès invité.

Règle : si une fonctionnalité oblige à assouplir une règle du socle pour exister,
c'est qu'elle relève de cette section.

**Où cela vit.** Un connecteur a une page à lui sous `/systemes/<clé>`, atteignable
depuis l'écran Systèmes, qui porte son écran, sa configuration et ses fonctionnalités.
Elle n'existe que quand il a quelque chose à montrer : un écran, une configuration ou au
moins une fonctionnalité déclarée. Sinon pas de lien, et l'adresse rend 404.
L'`entrypoint` d'une `ConnectorFeature` désigne un segment sous cette page.

**Un écran n'est pas réservé à une fonctionnalité hors socle.** Un connecteur peut en
porter un sans `configSchema` et sans `ConnectorFeature`, pour rendre lisible ce que la
collecte a écrit sur ce système. C'est par là que Scalingo obtient sa page. Un tel écran
lit le constaté, là où une tuile refait son propre chemin jusqu'au système. Il peut aussi
porter un geste, et la page ne dit alors plus qu'elle se contente de lire.

**Deux registres, un seul sens d'import.** Le contrat déclare la fonctionnalité, qui
est de la donnée pure et se résout contre les mêmes sondes que les capacités : la
ligne de commande doit pouvoir dire qu'une fonctionnalité est indisponible sans
charger le moindre composant. Le rendu passe par un registre d'interface, qui associe
une clé de connecteur à un chargeur d'écran. `src/ui/` connaît `src/connectors/`,
jamais l'inverse, et un test parcourt le graphe d'imports depuis les entrées en ligne
de commande pour tenir la propriété.

**Rien de spécifique dans les écrans génériques.** Le socle ne pose qu'un lien vers
cette page. La seule exception est le tableau de bord, où un connecteur pose ses propres
tuiles : c'est un chiffre, pas une fonctionnalité.

**Ce que vaut une tuile.** Une tuile est indicative. Elle n'écrit ni `SyncRun` ni
événement d'audit, elle n'est pas rejouable, et le contexte que le socle lui passe ne
contient pas de quoi laisser une trace, faute d'un journal ou d'un identifiant de run.
Règle dure : rien de ce qu'une tuile affiche **ne peut fonder une décision de coupure**.
Ce qui décide passe par la collecte, dont une tuile n'est pas une variante allégée : le
jour où un de ces chiffres doit décider quelque chose, il devient une capacité de
connecteur, avec son run et sa trace. Le socle ignore ce qu'une tuile contient, et une
tuile qui échoue, qui traîne ou qui ne répond jamais n'emporte que son propre cadre.

### 5.4 Interface d'exécution

```ts
interface Connector {
  readonly contract: ConnectorContract;
  probe: () => Promise<readonly CredentialProbe[]>;
  /** Ausculte le système distant avant de le lire. Un écart interdit la lecture. */
  diagnose?: (ctx: RunContext) => Promise<Diagnosis>;
  list?: (ctx: RunContext) => Promise<CollectResult>;
  plan: (intent: Intent, ctx: RunContext) => Promise<readonly PlannedStep[]>;
  /** Le retrait d'un seul accès constaté, sans les gestes propres à un départ. */
  planifierRetrait?: (acces: ObservedAccess, subject: SubjectRef) => readonly PlannedStep[];
  precheck?: (step: PlannedStep, ctx: RunContext) => Promise<PrecheckResult>;
  execute?: (step: PlannedStep, ctx: RunContext) => Promise<StepOutcome>;
}
```

`probe` et `plan` sont les seuls obligatoires. C'est ce qui fait d'un système purement
manuel un connecteur de plein droit : il ne sait ni lister ni exécuter, mais il sait dire qu'à
l'arrivée de quelqu'un il faut faire telle chose, avec le lien, le critère de
complétion et, quand cocher ne dit pas ce qui a été fait, la valeur que le pointage
réclame. Elle se fige avec la marche à suivre et reste hors de l'empreinte.

**Ce qu'un rôle veut dire.** Un connecteur peut nommer ses rôles par `libelleDuRole`, que
son contrat déclare. Sans lui, l'écran affiche le rôle tel que la collecte l'a lu. Le nom
vit dans le contrat et non dans l'écran, qui reste sans rien de propre à un système.

**Ce qu'un sujet porte.** `ConnectorContract` ne change pas quand un connecteur a
besoin d'en savoir plus sur la personne, c'est `SubjectRef` qui s'élargit. Son bras
`person` porte, pour un départ, les engagements ouverts sur le système interrogé, que
le socle a retrouvés sur les étapes qui les ont ouverts. Il porte aussi les objets que la
personne possède sur ce système, quand leur destin n'est pas `KEEP` et que le rattachement
de leur compte autorise un geste.

**Ce que la collecte ne lit pas.** Un connecteur qui lit les ressources de son système
sans pouvoir lire qui y a accès le déclare par `accesNonLus`, une phrase que les écrans
affichent à la place des accès. Un tel système ne compte jamais parmi les systèmes lus pour
les comptes, ni sur la fiche d'une personne, ni sur celle d'une startup, ni dans
l'inventaire : sa collecte réussie ne dit pas qu'une personne n'y a aucun compte.
`lisLesComptes`, dans le registre, tient cette règle pour tous les écrans. Le champ se
retire le jour où le système expose ses accès et que le connecteur les collecte.

L'invariant de collecte est porté par le type de retour, pas par la discipline de
chaque implémentation : `status: "ok"` implique l'absence d'erreurs.

`PlannedStep` porte une clé d'engagement facultative, que le connecteur remplit
selon la règle posée en §3.4. Elle reste hors de l'empreinte, comme le terme de
l'octroi.

La branche de succès de `StepOutcome` porte un credential émis. Aucun fichier de
`src/connectors/` n'accède à la base, et il ne le doit pas. Le connecteur remet ce
qu'il a obtenu, le socle écrit le compte machine et décide de ce qui se rend. La
moitié périssable ne descend pas là où l'autre se range. Elle remonte jusqu'à l'écran
par le résultat d'exécution, et elle n'entre ni dans `evidence`, qui devient le motif
journalisé de l'étape dans un journal à rétention indéfinie, ni dans aucune valeur de
formulaire que la revalidation rejouerait. Un passage interrompu par une écriture qui
lève rend encore ce qu'il a émis, et le dit sous `passageIncomplet`. Le journal de
l'émission ne porte que ce qui se reconnaît plus tard : le système, le détenteur, la
cible, les scopes et le terme.

### 5.5 Où vivent les credentials

Mixte, décidé système par système.

`fgp` pour tout credential à portée large que le fournisseur ne sait pas
cloisonner. Il porte le compte entier, et le
cloisonnement reposerait sinon sur le fait que notre code ne se trompe pas. Derrière
fine-grained-proxy, l'allowlist s'applique côté proxy et les appels sont journalisés
au même endroit. Le dispositif rétrécit ce que peut faire le porteur d'un blob, jamais
ce que peut faire l'instance de proxy qui l'a émis. L'application ne détient le jeton
amont que là où ce jeton est déjà celui de sa collecte.

Le jeton de compte Scalingo est ce cas. L'application le détient, s'en sert pour la
collecte, et l'envoie en clair au proxy à chaque émission. Il reste donc déclaré
`env`, là où la règle du dessus prescrirait `fgp`. Une émission rend un blob, qui porte
le jeton amont chiffré, et une clé client affichée une seule fois. Les deux ensemble
valent l'accès, et séparément rien. Le proxy n'offre ni révocation ni introspection, si
bien qu'un jeton émis se reprend en attendant son terme et par rien d'autre. L'échéance
est donc obligatoire à l'émission, et la base de cet outil est le seul registre de ce
qui a été émis.

`env` pour les fournisseurs qui savent émettre des credentials nativement restreints,
typiquement un jeton GitHub limité à une organisation.

`nominative: true` marque un credential lié à une personne physique. C'est une dette
explicite, qui apparaît dans l'interface et justifie de préférer un chemin dégradé
mais durable quand il en existe un.

### 5.6 Invariants

**Collecte.** Un connecteur ne retourne jamais `ok` s'il a avalé une erreur unitaire :
une pagination tronquée qui remonte `ok` produirait de fausses conclusions de
révocation. Et un run non `ok` ne fait rien disparaître, il conserve le dernier état
constaté.

Un champ `references` absent veut dire « pas regardé », une liste vide « regardé, rien ». Le
champ absent alors que la capacité `reference` est praticable, ou rendu alors qu'elle ne l'est
pas, est une erreur unitaire. Le passage devient `PARTIAL` et ne date rien.

Trois refus écartent une contenance sans écarter la ressource qui la déclare : un contenant
absent du relevé, une ressource qui se contient elle-même, une contenance à plus d'un
niveau. Chacun rend le run non `ok`. Jeter la ressource ferait tomber chacun de ses accès
dans « accès sur une ressource absente de la collecte », donc perdrait ce que l'outil existe
pour savoir. Une contenance perdue ne coûte rien, puisqu'elle n'ouvre aucun droit. Les trois
refus se jugent sur ce que le connecteur a déclaré et non sur ce qui survit aux deux autres.

**Exécution.** Précheck avant chaque étape, comparé à l'état attendu. « Déjà absent »
compte comme un succès, c'est le cas nominal quand une autre automatisation est passée
avant. L'empreinte du plan est recalculée au démarrage de l'exécution et pas seulement
à la confirmation. Clé d'idempotence unique par étape. Ordre de réversibilité
décroissante. Plafond de masse au-delà duquel une confirmation supplémentaire est
demandée. Et `ACTIONS_ENABLED=false` force tout en simulation, sans modification de
code.

### 5.7 Tests de contrat

La forme d'une réponse distante change sans prévenir. L'API de l'espace-membre n'a ni
versionnement ni revalidation de sortie, et les API Notion, SCIM comprise, ne sont pas
documentées : sans garde, la panne est silencieuse et se découvre au moment d'agir.

**Ce que la collecte voit seule.** Un champ **requis** qui disparaît fait écarter les
fiches par le schéma, donc rend un run non `ok`, donc n'efface personne. Aucun
dispositif supplémentaire n'est nécessaire pour ce cas.

**Ce qu'elle ne voit pas.** Un champ **facultatif** qui disparaît ne casse rien. Il
dérive en silence et ne laisse pour signe qu'un rattachement qui cesse lentement de se
faire, ou un rôle qui devient uniforme sans que personne ne le relie au fournisseur.

**D'où le diagnostic, porté par le connecteur et appelé par le socle avant toute
lecture.** `diagnose` est facultatif : chaque connecteur choisit à sa conception de
l'implémenter, quand ce qu'il lit est trop peu spécifié pour s'en remettre au hasard, ou
de s'en passer et laisser la collecte échouer d'elle-même quand elle suffit. Un
diagnostic qui rapporte quoi que ce soit **interdit la lecture** : le système répondrait
peut-être encore, mais ce qu'on en tirerait n'aurait plus le sens qu'on lui prête. Un
diagnostic qui échoue lui-même compte comme un écart, ne pas savoir dire si la forme a
changé n'autorisant pas à supposer qu'elle n'a pas changé.

**Un test de contrat existe en plus, et ne s'exécute automatiquement nulle part.** Il
vérifie la même chose plus finement, à la main, par quelqu'un qui détient déjà le
credential. Le mettre sur un déclencheur demanderait de confier ce credential à un
runner : sur un dépôt public, quiconque peut pousser un workflow l'exfiltre ; en
production, une suite de tests n'a pas sa place dans un environnement d'exécution.

### 5.8 Catalogue

Un système du catalogue apparaît dans les écrans dès que son connecteur est écrit, quel
que soit son tier. Un système en `manual` ne coûte qu'une entrée de configuration et un runbook, et rend
l'offboarding complet au lieu de partiel.

| Système | Objet | Tier visé |
|---|---|---|
| `notion` | membres du workspace, par SCIM | `auto` |
| `notion-trombi` | page trombinoscope d'une personne | `manual` |
| `espace-membre` | adresse `beta.gouv.fr` et son statut | `auto`, lecture seule |
| `github` | organisations déclarées sous `connectors.github.organisations` | `auto` |
| `vaultwarden` | membres de l'organisation, sur l'instance auto-hébergée | `auto` en lecture, retrait `manual` |
| `scalingo` | collaborations par application, rôle compris, et jetons restreints | `auto` |
| `monservicesecurise` | services de l'ADEME, sans leurs contributeurs | `auto`, lecture seule |
| `scaleway` | comptes et applications de l'organisation, leur appartenance aux groupes, le nombre de leurs clés et le créateur de chaque application | `auto` en lecture, retrait `manual` |
| `grafana` | comptes de l'organisation et appartenance aux équipes, sur l'instance auto-hébergée | `auto` en lecture, retrait `manual` |
| `teams-o365` | appartenance à l'équipe Teams de l'incubateur, lue par son bot | `auto` en lecture, retrait `manual` |

`github` vise `auto` : c'est le seul dont le fournisseur sait émettre un credential
nativement restreint à une organisation, sans proxy. C'est aussi l'accès le plus critique
du parc. L'octroi porte sur l'organisation ou sur une de ses équipes, que le modèle nomme
par l'identifiant court de son adresse. Un modèle retire aussi une équipe seule, visée
par son identifiant numérique, sans toucher à la place dans l'organisation. Au retrait de
l'organisation, restent à la main un administrateur de l'organisation, comme la
propriété d'une application chez Scalingo, plusieurs comptes de la personne dans une même
organisation, une invitation en attente et une appartenance à une équipe seule. Il relève
aussi, comme objets possédés, les dépôts où un compte de type `User` est admin en
collaborateur direct, hors propriétaires de l'organisation, dont le rôle direct ne se lit pas. Un tel dépôt se transfère à la main au départ, sauf s'il est archivé ou
qu'une équipe l'administre.

`scalingo` n'a pas d'organisation à viser : l'API v1 n'en expose aucune, et la gestion
des utilisateurs y reste au niveau de l'application. Les collaborations restent donc au
niveau de l'application, un couple personne fois application dont le rôle tient dans un
seul booléen. Les applications se regroupent par projet, et un projet n'a pas de membres.
Le parc se lit sur toutes les régions que le fournisseur annonce. Le connecteur émet en
plus des jetons restreints pour un tiers, sous une seconde nature d'octroi. Son jeton
hérite de tous les droits du compte qui l'a créé, sans que le fournisseur sache le
restreindre : c'est le cas d'école inverse de `github`, et la seule raison pour laquelle
il n'en porte qu'un seul jeton là où `github` en porte deux. Le second credential qu'il
déclare est l'adresse de ce proxy, et non un second jeton.

`teams-o365` passe par `teams-bot-incubateur`, le bot Teams de l'incubateur, qui porte l'accès à
Graph, le compte de service et le certificat. L'application appelle cette brique
sans jamais détenir les credentials Microsoft. Le bot lui expose, sous
`/account-manager`, le relevé de l'équipe (`/snapshot`), l'octroi et le retrait (`PUT` et
`DELETE` sur `/grants/{identité}/{ressource}`) et l'historique des retraits (`/removals`).
Seul le relevé est lu aujourd'hui.
Une adresse en `@ademe.fr`, `.ext@ademe.fr` compris, entre dans l'équipe comme membre.
Toute autre adresse y est invitée, ce qui crée un compte invité dans l'annuaire. Le bot
ne supprime jamais rien de l'annuaire. Retirer quelqu'un de l'équipe laisse son compte en
place, et seuls les invités retirés sont signalés aux responsables techniques. La
suppression d'un compte, `.ext@ademe.fr` ou invité, sera donc une étape manuelle du plan
de départ.

### 5.9 Premiers connecteurs implémentés

Huit connecteurs sont implémentés, `github`, `notion`, `scalingo`, `monservicesecurise`, `scaleway`, `grafana`, `vaultwarden` et `teams-o365`. Ceux que décrit
cette section éprouvent le contrat chacun autrement : de part et d'autre de la ligne
`auto` contre `manual` pour `notion` et `notion-trombi`, sur ce que le contrat ne savait
pas encore dire pour `scalingo`.

**`notion`**, tier `auto` : membres du workspace par SCIM. Un siège attribué sans
identité en face est un compte isolé. Son credential est généré par un **compte de
service** propriétaire de l'organisation, parce que Notion révoque le jeton au départ de la
personne qui l'a créé comme à son simple changement de rôle. N'importe quel propriétaire
de workspace peut encore le retirer. Il porte l'écriture sur le workspace entier et ne se
cloisonne pas côté fournisseur ; il reste en `env`, l'application le détenant déjà pour
sa collecte. Le retrait part seul pour un membre ordinaire, `member` ou
`restricted_member`. Restent à la main un propriétaire, un administrateur des membres, un
membre dont SCIM ne rend pas le rôle et plusieurs comptes de la même personne. Le compte de service qui a créé le jeton est le
seul que l'API ne sait pas retirer, trou permanent du chemin de révocation.

La gestion des invités reste une fonctionnalité propre, portée depuis
`n8n-automations`, mais elle ne peut pas reposer sur ce credential : SCIM ne sait ni les
lire ni les gérer, et Notion les compte à part des membres. Conséquence à tenir partout
où se décide une coupure : une fiche sans compte Notion ne signifie pas sans accès à
Notion.

**`notion-trombi`**, tier `manual`, n'est pas implémenté. Il est prévu pour créer ou
mettre à jour la page d'une personne dans le trombinoscope à l'arrivée, l'archiver au
départ. Le choix est délibéré : c'est
un octroi et non une révocation, il produit une tâche lisible plutôt qu'un appel
d'API, et il porte sur une référence où archiver ne veut pas dire supprimer. Si le
contrat ne sait pas exprimer ce cas aussi bien qu'une révocation SCIM, il est faux.

**`scalingo`**, tier `auto` sur les trois capacités : collaborateurs des applications, sur
toutes les régions que le fournisseur annonce. L'octroi y couvre deux natures, la
collaboration et l'émission d'un jeton restreint derrière le proxy. La seconde n'est
automatique que si l'adresse du proxy répond en plus du jeton de compte, et elle sort en
étape manuelle sinon. Il a demandé au socle trois choses qu'aucun connecteur n'avait
exigées jusque-là, et qui valent pour tous.

D'abord, **ce qu'un connecteur reçoit au départ**. Il ne recevait que le `username`
beta.gouv, si bien que rien ne lui disait sur quelles ressources la personne détenait un
accès. `github` ne s'y heurtait pas, ses organisations étant déclarées en configuration
et au nombre de deux, mais un parc de dizaines d'applications ne supporte pas qu'on émette
un geste par ressource déclarée. `SubjectRef` porte donc les accès constatés du système
interrogé, et seulement ceux dont le rattachement autorise déjà une coupure : une
ressemblance n'en produit toujours aucune. Il porte aussi l'adresse dont le socle répond,
pour les systèmes qui invitent sur une adresse et non sur un compte, lesquels n'ont rien à
viser tant que la personne n'est pas venue. Le `role` de chaque accès en fait partie, et il
décide de la nature du geste. Un accès `owner` ne se coupe pas, il se transfère, et le
pointage du transfert réclame le compte du repreneur, que le journal garde. Un
propriétaire ne figure dans aucune liste de collaborateurs, si bien qu'un retrait se
solderait en succès sans que rien n'ait changé de main.

Ensuite, **une révocation qui ne suffit pas**. Retirer un collaborateur ne change ni les
variables d'environnement ni les identifiants de base, et le mot de passe de l'utilisateur
par défaut d'une base passe par le support du fournisseur. Une seule étape cochée « fait »
affirmerait donc une coupure qui n'a pas eu lieu : le connecteur en émet deux, la coupure
et la rotation des secrets, sous deux clés distinctes et sous le même système. C'est le
premier cas où un geste automatique ne se suffit pas à lui-même, et le contrat l'exprime
sans rien assouplir.

Enfin, **ce qu'une étape remet**. Émettre un jeton fabrique un credential, et aucun
fichier de `src/connectors/` n'écrit en base. L'étape le remet donc au socle, qui range la
moitié durable en compte de service, pendant que la moitié périssable remonte jusqu'à
l'écran par le résultat d'exécution pour n'être montrée qu'une fois. Un passage interrompu
la remonte quand même, le jeton existant déjà chez le fournisseur.

Ce lot apprend deux formes au socle. La contenance est une forme du constaté, une
ressource pouvant en contenir d'autres sur un seul niveau. La clé d'engagement pose la
frontière entre ce qu'une collecte relira et ce qu'aucune API ne listera jamais, et une
étape d'octroi la porte quand ce qu'elle ouvre ne reparaîtra dans aucune collecte.
Scalingo est le premier système à tomber des deux côtés de cette frontière, un
collaborateur invité se relisant, un jeton émis non.

Deux autres traits valent d'être notés parce qu'ils se reverront. Les environnements de
revue sont écartés du périmètre sur leur seule ascendance : ils se détruisent en deux
jours, une révocation dessus n'a pas de sens, et les garder noierait la file des constats.
Et faute d'un total annoncé ou d'une pagination sur la moindre de ses routes, la collecte
se recoupe elle-même, un relevé par application contre une vue consolidée, une divergence
valant erreur unitaire. Cela prouve la cohérence et non l'exhaustivité.

**`monservicesecurise`**, tier `auto` en lecture seule : les services que voit la clé du
référent des services de l'ADEME. Son API publique rend chaque service avec son nombre de
contributeurs, jamais leur liste. La collecte en tire des ressources, qu'un opérateur
rattache aux startups comme les autres (ADR-0004), et aucun compte ni aucun accès. C'est le
premier connecteur à déclarer `accesNonLus`, pour qu'aucun écran ne lise ce vide comme un
service sans contributeur. Sa clé est nominative : elle se demande depuis le compte d'une
personne et meurt avec lui. Il ne déclare ni octroi ni retrait, l'API n'en offrant aucun.

**`scaleway`**, tier `auto` en lecture et `manual` au retrait : les comptes de l'organisation Scaleway de
l'incubateur, ses applications IAM et leur appartenance aux groupes. La collecte lit quatre listes de
l'IAM, les comptes, les groupes, les applications et les clés d'API, puis les créations d'applications
au journal d'audit, dans ses deux régions. Chaque compte porte un accès à
l'organisation, de rôle `owner` ou `member`, chaque application un accès de rôle `application`, et
chaque appartenance à un groupe un accès à ce groupe. Ce qu'un groupe donne n'est pas lu, son
nom dit le type d'accès, et un groupe se rattache à sa startup comme toute ressource (ADR-0004).
Les groupes que Scaleway gère lui-même sont écartés, leur appartenance n'étant jamais listée. Une
application se relève sous le nom « application <nom> » : ce préfixe empêche qu'une application nommée
comme une adresse ou un username se rattache d'office à une personne. Elle reste donc isolée jusqu'à ce
qu'un opérateur la déclare en compte de service ou la rattache à une personne, et sa startup, lue du tag `startup=`, s'affiche sans
rien rattacher. Son créateur s'affiche de la même façon, « inconnu » quand le journal ne porte pas la
création. Ce détail est relu à chaque collecte, donc un créateur connu redevient inconnu quand son
événement sort du journal, et sa ligne disparaît le temps d'un passage où le journal est illisible.
L'adresse IP, l'agent
et le corps de la requête que porte un événement ne sont ni lus ni conservés. Un journal illisible
rend le passage partiel. Les clés d'API ne sont que comptées, avec celles qui n'ont pas de date d'expiration.
Ni leur identifiant ni leur secret n'est conservé. Un compte verrouillé reste relevé,
avec cette information, puisqu'un déverrouillage lui rend tout. Chaque liste annonce son total, et
une lecture qui ne le retrouve pas rend le passage partiel. Sa clé appartient à une application IAM
et ne dépend d'aucune personne. Un départ reçoit
une étape de retrait à la main, que le compte soit relevé ou non, et une seconde pour les applications
rattachées à la personne, qui ne figurent jamais dans la liste des comptes. Il ne déclare aucun octroi.

**`grafana`**, tier `auto` en lecture et `manual` au retrait : les comptes de l'organisation de l'instance Grafana et
leur appartenance aux équipes. C'est le premier connecteur dont l'adresse se règle, l'instance étant
auto-hébergée : `GRAFANA_URL` vit en environnement, comme tout branchement (ADR-0001). Chaque compte
porte un accès à l'organisation, sous le rôle que Grafana rend, et chaque appartenance à une équipe un
accès à cette équipe. Le rôle d'administration s'écrit `admin`, pour entrer dans le compte du §3.2. Ce
qu'une équipe ouvre n'est pas lu, et une équipe se rattache à sa startup comme toute ressource
(ADR-0004). Un compte désactivé reste relevé, avec cette information. La liste des comptes n'annonce
aucun total, celle des équipes annonce le sien. Les administrateurs de l'instance entière ne se
distinguent pas, l'API de l'organisation ne les désignant pas. Son jeton est celui d'un compte de
service. Un départ reçoit une étape de retrait à la main, que le compte soit relevé ou non. Il ne
déclare aucun octroi. Il a été écrit depuis la documentation de l'API, sans
instance sous la main : son test de contrat reste à lancer le jour où le jeton existe.

**`vaultwarden`**, tier `auto` en lecture et `manual` au retrait : les membres de l'organisation du
coffre de mots de passe. Vaultwarden ne sert pas l'API publique de Bitwarden. La collecte lit donc celle
de son client, sous la clé d'API d'un compte dédié, gestionnaire de l'organisation, et sa capacité
`list` se déclare `fragile`. Chaque membre porte un accès à l'organisation sous son type, `owner`,
`admin`, `manager` ou `user`. Un type que le connecteur ne connaît pas n'est rangé sous aucun rôle : le
membre est écarté et le passage devient partiel. Une invitation qui n'est pas confirmée porte le
préfixe `invite:`. Un membre révoqué reste relevé, avec cette information, et chaque compte dit si sa
double authentification est activée. Ce qu'un membre voit, collections et groupes, n'est pas lu : la
question posée est qui a accès au coffre. La liste n'annonce aucun total. Un départ reçoit une étape de
retrait à la main, que le compte soit relevé ou non, et sa marche à suivre rappelle de renouveler les
secrets que la personne voyait. Il ne déclare aucun octroi. Il a été écrit depuis le code source du
serveur, sans instance sous la main.

**`teams-o365`**, tier `auto` en lecture et `manual` au retrait : les membres de l'équipe Teams de l'incubateur, tels que
son bot les relève. Le connecteur ne parle pas à Microsoft. Il lit une seule route du bot,
`/account-manager/snapshot`, sous un jeton d'appelant, et le bot garde seul l'accès à Graph. Chaque
membre porte un accès à l'équipe, de rôle `owner`, `member` ou `guest`, et un invité qui n'a pas encore
accepté le porte sous le préfixe `invite:`. Les canaux standards que le bot rend ne deviennent pas des
ressources, un canal standard étant ouvert à tous les membres de l'équipe. Les canaux privés et
partagés ne sont pas lus par le bot. Le relevé porte un numéro de version, que le bot incrémente à
chaque rupture de forme : une autre version que celle que le connecteur lit fait échouer la collecte
au lieu de la laisser conclure. Ce que le bot dit n'avoir pas lu en entier rend le passage partiel, et
le nombre de membres qu'il annonce se compare à ceux qu'il rend. Le compte `.ext@ademe.fr` d'une
personne n'est pas relevé, le bot ne lisant pas l'annuaire. Un départ reçoit une étape de retrait à la
main, que le compte soit relevé ou non, bien que le bot sache retirer un membre. Il ne déclare aucun
octroi. Il a été écrit depuis le code source du bot, sans jeton sous la main.

---

## 6. Octroi et profils

À terme, tout accès accordé passe par l'outil, ou y est déclaré quand il a été posé à
la main. Sans cette règle, le déclaré ment en quelques semaines. La collecte reste le
filet : elle révèle les accès accordés hors de l'outil, ce qui permet de les
régulariser au lieu de les découvrir au départ de la personne.

Un profil est un ensemble d'accès et d'étapes associé à un rôle. Ses accès vivent dans le
fichier de politique. Ses étapes vivent en base, dans un modèle d'arrivée et un modèle de
départ dont le propriétaire est `*profil:<clé>`. Un dossier porte zéro, un ou plusieurs
profils, et chacun ajoute sans rien retirer ni modifier. Le dossier fige leurs clés dans
`AccessCase.profileKeys` : sans elles, un plan recalculé ne retrouverait aucune de ses
étapes d'octroi et se déclarerait obsolète tout seul. Une clé retirée de la politique
n'apporte plus d'accès, et ses étapes restent en base sous l'ancienne clé, que l'écran des
modèles signale. Deux profils qui ouvrent le même accès donnent une seule étape, à
l'échéance la plus courte.

Un profil au plus porte `base: true`. Il s'applique à toute arrivée sans être proposé au
choix, et un second fait refuser la politique au chargement. Voir
[ADR-0005](adr/0005-profils-cumulables-et-champs-d-etape.md).

**Pour les accès, l'arrivée et le départ ne sont pas symétriques, et ne peuvent pas
l'être.** Une arrivée applique des profils, c'est-à-dire une déclaration. Un départ ne les
retire pas, il n'en reprend que les étapes, et propose ceux de la dernière arrivée close.
Pour les accès, il révoque ce que la collecte a constaté sur la personne, compte par
compte. Couper sur une déclaration supposerait que rien n'a bougé depuis, quand tout le
reste de ce document part de l'inverse, et laisserait ouvert précisément ce qu'aucun
profil n'avait prévu. La symétrie livrée est celle du dossier et du plan, un seul modèle
de données, pas celle du profil. Un dossier libre suit la même règle dans les deux sens. Il
ouvre des accès déclarés, et ne retire que des accès constatés, choisis un par un.

Un accès hors profil porte une justification et une échéance. Un accès élevé porte une
échéance obligatoire et ne se reconduit jamais par prolongation de mission, sans quoi
un rôle d'administration se renouvelle silencieusement.

### Qui agit, et comment on valide

**Agir se décide à deux niveaux.** La liste qui nomme les opérateurs vit hors du dépôt,
avec la configuration de déploiement, voir §3.1 : elle ouvre l'outil entier. Ce n'est pas
celle qui dit l'appartenance à l'incubateur, laquelle se déclare dans la politique et se
calcule, voir §2.3 : rien n'oblige les deux à coïncider, et les confondre ferait lire une
règle d'autorisation là où il n'y a qu'un rattachement. Le second niveau est un droit par
objet : une participation ouvre **un** dossier et rien d'autre, elle est datée, motivée,
nominative et bornée dans le temps, et elle ne confère jamais la qualité d'opérateur. Un
droit ne s'additionne pas en un rôle : qui en détient dix a dix dossiers, pas un pouvoir.

**Valider veut dire deux choses distinctes, à deux étages.** Sur le plan, c'est
regarder avant d'agir : il est calculé et figé avec son empreinte, l'opérateur le lit
et confirme, l'empreinte est recalculée au démarrage de l'exécution, et un écart
repasse en confirmation. Sur l'étape, c'est le second regard : une étape peut nommer
qui doit la faire et qui doit croire ce qui y est déclaré, et tant que ce regard n'a
pas eu lieu, elle n'est pas soldée et le dossier ne se clôt pas. Les deux étages sont
indépendants, le régime d'écriture du second est décrit en §3.4, et tout est
journalisé nominativement aux deux.

**Ce sont les modèles de plan qui nomment l'acteur et le contrôleur d'une étape**, et
l'écran qui les édite le propose. C'est de la donnée, pas du code : une répartition se
décide là où le geste se déclare, elle se fige dans l'étape au calcul du plan, et une
répartition impossible se refuse dès l'écriture du modèle plutôt qu'au moment
d'assembler, loin de l'écran qui l'a écrite. Les connecteurs peuvent en nommer un aussi,
le contrat le prévoit, et aucun ne le fait. Une étape qui ne nomme personne se croit sur
parole, ce qui est le cas de toutes celles qu'aucun modèle n'a réparties.

Un geste que deux origines demandent n'est retenu qu'une fois, sur la règle du premier
arrivé, et les deux exemplaires ne réclament plus forcément le même regard : celui qui
gagne peut se croire sur parole là où le perdant voulait un contrôle, et c'est sa
répartition seule qui entre dans l'empreinte. L'écart le dit à part, sans quoi la perte
serait indiscernable d'un doublon ordinaire.

**Le porteur passe avant l'opérateur devant son propre dossier.** Sans cette priorité,
quelqu'un instruirait son propre départ et validerait ses propres cases. Elle lui
retire la signature et non le pointage : un opérateur qui part coche ses étapes, celles
qu'un contrôleur attend restent en attente, et c'est son rôle de personne concernée,
reconnu avant celui d'opérateur, qui l'empêche de les signer. La règle qui interdit de
valider sa propre déclaration, comparée sur le nom et non sur le rôle, joue sur le
dossier d'un tiers, contre l'opérateur qui validerait ce qu'il vient de déclarer. La lui
retirer au pointage aussi rendait son propre départ non enregistrable, sur un outil qui
compte un mainteneur.

**Et sur un outil qui n'en compte qu'un, une étape sous contrôle rend son propre départ
inclôturable.** Il la pointe, elle attend, il ne peut pas la signer, donc le plan ne se
solde pas et la clôture refuse. Ce n'est pas un défaut mais le sens même de la règle : la
seule façon de la satisfaire est qu'un second nom existe. La sortie est un geste de
déploiement et non un geste dans l'outil, et elle vaut d'être connue avant d'en avoir
besoin : la liste de secours et celle des opérateurs se fondent en une seule au moment de
décider qui agit, si bien qu'un nom ajouté à la première est un opérateur de plein droit
devant un dossier et peut porter le second regard.

**Comparer des noms a un bord, et il reste ouvert.** Un même humain peut porter deux
identifiants, celui de l'allowlist et celui d'une fiche fabriquée en doublon : opérateur, il
pointe en substitution sous le premier ; entré par l'adresse de la seconde, il devient
délégué et signe ce qu'il a lui-même déclaré. Rien dans la garde ne peut le voir. L'ancrer
sur la fiche plutôt que sur le nom n'est pas la sortie : la qualité d'opérateur ne se calcule
que sur la voie espace-membre, et une session d'opérateur ne porte pas de fiche. Le doublon
ne se fusionne pas non plus : une fusion passe par un renommage, et l'identifiant d'un
opérateur y est refusé comme destination, comme il l'est déjà à la création d'une fiche. La
sortie est de retirer à la fiche fabriquée son droit de participation, ou de ne jamais le lui
octroyer.

Pas d'approbateurs multiples, pas de fenêtre de rétractation, pas de quorum. Ce qui
protège contre le fait qu'une personne décide seule pour une autre est le second
regard, posé étape par étape là où il vaut la peine, plutôt qu'un rite appliqué à tout.
Seul garde-fou de volume conservé : le plafond de masse.

**La délégation est là, et elle ne s'est pas greffée où ce document l'avait prévu.** La
prévision décrivait une délégation de l'initiative, un lead dont le plan naîtrait en
attente au lieu de naître confirmable. Cette forme ne tient pas : un plan ne porte pas
d'état propre, il se déduit de ses étapes. Ce qui a été livré est autre chose, une
délégation de l'exécution déclarative : quelqu'un qui n'est pas opérateur voit un dossier
et y pointe les étapes qui le nomment, sans en calculer ni en confirmer aucun. L'attente
était bien le mécanisme, elle vit sur l'étape et non sur le plan.

Le droit vit dans `CaseParticipation` : un couple dossier et personne, avec son motif, son
auteur, sa date et son échéance, révocable et jamais reconduit tacitement. Il se relit à
chaque geste plutôt que de se figer dans la session, si bien qu'une révocation vaut
immédiatement. Il ouvre deux portes d'entrée, l'espace-membre pour qui en est, une adresse
de courriel pour qui n'en est pas, et la qualité d'opérateur ne se calcule que sur la
première : un identifiant de fiche se renomme, et rien ne le compare à la liste en le
renommant.

---

## 7. L'API espace-membre : ce qu'elle donne, et ses pièges

La collecte lit l'API v1, documentée sur `/api/docs`. Une clé `em1…` part en
`Authorization: Bearer`, et chaque route exige ses portées : `members:read` et
`startups:read` ici. Trois routes sont utilisées, jamais avec un `uuid` : `/api/v1/incubators/{ghid}/startups` pour les
produits et leurs phases, `/incubators/{ghid}/members` pour le périmètre, et
`/members/{username}` pour une fiche complète. Une collection arrive dans
`{ data, meta }`, par pages de cent au plus, une fiche dans `{ data }`.

**Le périmètre de la clé s'ajoute à celui du chemin.** Une clé limitée à une startup
rend, sous un succès, les seuls membres de cette startup. `meta.perimeter` le dit, et
la collecte refuse tout autre périmètre que `global` ou celui de l'incubateur. Elle
refuse aussi une lecture dont une page manque, commence ailleurs que demandé ou voit
son total changer, ou qui rend deux fois le même `uuid`. Un absent s'y lirait comme
un départ. Un départ et une arrivée croisés entre deux pages restent invisibles.

**Une fiche hors du périmètre de la clé répond 403, pas 404.** Seul le 404 range une
personne parmi les introuvables. Les transverses déclarés et le rattachement d'un
compte isolé lisent des fiches hors de l'incubateur, d'où une clé de périmètre global.

**`communication_email` dit à quelle adresse joindre quelqu'un.** Absente de la
première version de la v1, elle y revient depuis `betagouv/espace-membre-next#1615`. Le
schéma la tient pour facultative, et le test de contrat exige qu'elle soit rendue.

**Une adresse de contact collectée joint, elle n'identifie pas.** Quand le membre a
choisi sa secondaire, c'est lui qui l'a déclarée, et rien ne prouve qu'il en détient la
boîte. Le rapprochement par adresse exacte ne lit donc que la principale, plus l'adresse
de contact d'une fiche locale, qu'un opérateur a saisie. La connexion par adresse lit la
principale d'une fiche collectée et l'adresse de contact d'une fiche locale. Une arrivée
invite, et un départ retire, sur cette même adresse prouvée (`adresseProuvee`).

Le prix est assumé : un compte qu'un membre a ouvert avec sa propre secondaire ne se
rattache plus seul, il passe par la file des isolés. Les rattachements posés avant cette
règle par une secondaire sont rendus à cette file au passage suivant, avec une trace
`identite.preuve-perimee` dans le journal.

Quatre pièges vérifiés sur l'API protégée qui a précédé la v1, à connaître avant de
toucher au mapper. Le test de contrat ne revérifie que le dernier.

**Les missions d'un membre scopé sont restreintes à l'incubateur.** C'est ce qui rend
la liste directement exploitable, mais une personne rattachée par sa seule équipe n'a
alors aucune mission : sans lire sa fiche complète, elle n'aurait pas d'échéance.

**Une mission peut porter des produits d'un autre incubateur.** Seuls les `ghid` du
périmètre sont retenus, sinon des produits étrangers entreraient dans la fiche.

**Les dates n'ont pas la même origine selon le champ.** Une fin de mission arrive à
minuit UTC, une fin de phase à 23h00 UTC, soit le lendemain à Paris. Tronquer la
chaîne décalerait cette seconde d'un jour et couperait un accès la veille du dernier
jour travaillé. Tout passe par le fuseau de Paris.

**Le filtre d'activité ne se demande pas.** La liste des membres accepte
`status=active` ; son défaut renvoie aussi les missions terminées, et c'est ce qu'il
faut. Masquer les partants reviendrait à ne jamais leur couper leurs accès, au moment
précis où il le faudrait.

Un document OpenAPI existe désormais et les réponses sont validées par un schéma en
sortie, mais le dépôt a supprimé des pans entiers de fonctionnalités en quelques
mois. D'où le test de contrat de la section 5.7, `src/lib/espace-membre.contrat.test.ts`,
qui se lance à la main.

**Rien n'est cru sur parole en entrée.** Ce que leur contrat déclare obligatoire est
exigé à la lecture, sans quoi un champ renommé chez eux se lirait ici comme une
valeur absente : tout le monde deviendrait sans échéance, plus personne n'expirerait,
et aucune erreur ne serait levée. Un élément illisible est écarté seul plutôt que de
faire tomber le périmètre entier ; l'écart remonte, donc la collecte ne se dit pas
complète, donc elle ne date aucune disparition.

Cette validation attrape un changement de structure, pas la disparition d'une valeur
facultative. Une date de fin de mission peut légitimement manquer, celle d'une
mission en cours : si ce champ était renommé sans rien changer d'autre, le silence
serait indétectable ici. C'est au test de contrat, quand on le lance, de s'étonner que
plus aucune échéance ne remonte.

**La connexion lit la même API, avec la même clé.** Le provider NextAuth du login
(`@incubateur-ademe/next-auth-espace-membre-provider`, depuis sa 1.0.0) résout un
username par `/api/v1/members/{username}`, en `Bearer` avec `ESPACE_MEMBRE_API_KEY`. Il
envoie le lien à la principale ou à la secondaire, selon la préférence
`communication_email`. Sans préférence, il prend la principale d'un membre actif et la
secondaire d'un membre inactif, chacune retombant sur l'autre quand elle manque.

---

## 8. Ce qui reste à trancher

- Un modèle de plan sait nommer un contrôleur, aucun n'en nomme sur ce déploiement, et
  les profils n'en posent pas. Un seul connecteur en pose un : `scalingo`, sur la reprise
  d'un jeton émis (`reprisesDesJetons`, `src/connectors/scalingo.ts`). Hors de cette
  étape, la moitié « personne n'instruit son propre départ de bout en bout » est donc
  tenue par une donnée et non par du code : elle devient vraie le jour où un opérateur
  pose ce contrôleur sur les étapes de sortie qu'il juge sensibles, et ce geste n'est pas
  une livraison. L'écran des modèles avertit tant qu'aucune étape de sortie du départ
  n'attend de second regard, et se tait dès qu'une l'attend.
