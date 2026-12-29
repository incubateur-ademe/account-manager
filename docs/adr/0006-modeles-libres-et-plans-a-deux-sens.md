# ADR-0006 : ouvrir les modèles à d'autres cas que l'arrivée et le départ

## Statut

Accepted

Date : 2026-12-29

## Contexte

Une personne qui change d'équipe gagne des accès et en perd d'autres. L'outil ne sait pas préparer ce
mouvement en un seul plan. Il ne connaît que deux modèles, l'arrivée et le départ, et le sens d'un
dossier s'impose à toutes ses étapes.

La cible tient en trois définitions :

- un **modèle** est une liste d'actions nommée ;
- un **dossier** et son plan sont l'application d'un modèle à une personne, dans un cas donné ;
- une **action** est une entrée, une sortie ou un geste neutre. Elle se fait à la main ou passe par un
  connecteur.

### Ce que le code dit déjà

**Un propriétaire a deux modèles au plus.** `PlanTemplate` est unique par `ownerKey` et `kind`, et ne
porte aucun nom (`prisma/schema.prisma:853`).

**Une étape de modèle n'a ni sens ni système.** Son sens vient du modèle, par la table `CAPACITE`
(`src/core/modele-plan.ts:77`).

**Une étape de plan porte déjà son propre sens.** `PlanStep` tient `capability` et `systemKey` ligne par
ligne (`prisma/schema.prisma:735`). Un plan qui ouvre et qui coupe se range sans changer cette table.

**Le calcul d'un plan interroge les connecteurs dans un seul sens.** `INTENTION` associe un verbe à
chaque sens de dossier (`src/lib/dossier.ts:59`).

**Un départ lit déjà les octrois de tous les plans d'une personne.** `engagementsOuverts` passe par le
dossier ou par le sujet, sans filtrer le genre (`src/lib/geste.ts:134`).

**Presque aucun connecteur ne sait retirer un accès précis.** Le retrait GitHub vise l'organisation
entière (`src/connectors/github.ts:1018`), et celui de Notion le workspace entier
(`src/connectors/notion.ts:509`). Grafana, Vaultwarden, Teams et Scaleway sortent un retrait manuel du
compte (`src/connectors/retrait-manuel.ts:27`). Seul Scalingo compte par application
(`src/connectors/scalingo.ts:1610`). L'octroi GitHub ne vise pas non plus une équipe
(`src/connectors/github.ts:103`).

### Contraintes

- Les 34 étapes saisies en production se conservent, avec leurs clés.
- Les boutons « Préparer l'arrivée » et « Préparer le départ » ne changent pas.
- Les profils et les compléments des startups gardent leur comportement.
- Un départ retire toujours tous les accès constatés, sans qu'un modèle ait à les nommer.
- Une identité `HEURISTIC` ou `NONE` ne produit aucune révocation.

## Décision

**Le sens passe du dossier à l'action, et un modèle devient une liste d'actions nommée. L'arrivée et le
départ sont deux modèles système, construits comme les autres.**

### Le modèle

`PlanTemplate` gagne un `label`, et `TemplateKind` une troisième valeur, `CUSTOM`.

| | Modèle système | Modèle libre |
|---|---|---|
| Lesquels | Arrivée, départ | Autant que voulu |
| Création | Fournis par l'outil | Par un opérateur, dans `/modeles` |
| Suppression | Impossible | Possible, le plan courant reste exécutable |
| Contenu | Obligatoire | Facultatif, non vide pour s'appliquer |
| Étapes des profils | S'ajoutent | S'ajoutent |
| Accès des profils | Ouverts à l'arrivée | Proposés, à cocher |
| Compléments des startups | Selon `startupsMayExtend` | Selon `startupsMayExtend` |

L'unicité par `ownerKey` et `kind` devient un index partiel, limité aux deux modèles système. Un modèle
libre appartient à l'incubateur, et son nom est unique.

**L'obligation porte sur le modèle de l'incubateur.** Sa dernière étape ne se supprime pas. Un modèle
système vide se signale dans `/modeles` et refuse l'ouverture d'une arrivée. Il ne refuse jamais un
départ, dont les retraits viennent des accès constatés.

### Les compléments

**Une startup ou un profil complète un modèle libre comme un modèle système.** Le complément ajoute des
étapes et n'en modifie aucune. En cas de doublon, l'étape de l'incubateur l'emporte sur celle d'une
startup.

Le complément d'un modèle libre désigne le modèle qu'il complète, par un champ `extendsId`. Un
propriétaire a au plus un complément par modèle libre. Supprimer le modèle supprime ses compléments, et
l'écran les compte avant de confirmer. La suppression se refuse tant qu'un dossier repris attend la
confirmation de son nouveau plan, faute de quoi ce dossier ne pourrait ni se confirmer ni s'annuler.

`startupsMayExtend` se règle sur chaque modèle, fermé par défaut.

Les startups qui complètent un plan dépendent de ce que le modèle demande :

- avec une startup quittée et une startup rejointe, la première apporte ses étapes de sortie et la
  seconde ses étapes d'entrée. Les étapes neutres viennent des deux ;
- sans choix de startup, ce sont les startups actuelles de la personne.

Les profils se choisissent au moment d'appliquer le modèle, et plusieurs se cumulent selon l'ADR-0005.
Leurs étapes s'ajoutent au plan. Leurs accès se proposent sans être cochés, et ceux que la personne a déjà
sont signalés. Seuls les accès cochés entrent dans le plan.

### L'action

`PlanTemplateStep` gagne deux champs.

- `direction` vaut `ENTRY`, `EXIT` ou `NEUTRAL`. Dans un modèle système, elle est préremplie avec le sens
  du modèle et reste modifiable.
- `access` est facultatif et n'existe que sur les étapes de l'incubateur, dans un modèle libre. Il désigne
  un accès géré par un connecteur. Un complément ne porte que des étapes manuelles.

À l'entrée, `access` porte le système, le scope et la durée, sous la forme des accès de profil
(`src/core/policy.ts:58`). Les mêmes contrôles s'appliquent, dont l'échéance exigée pour un rôle élevé. Le
scope peut rester à choisir au moment d'appliquer le modèle, par exemple l'équipe à rejoindre.

À la sortie, `access` ne porte que le système, ou aucun pour tous les systèmes. Les accès à retirer se
choisissent sur la personne.

Une action neutre se pointe comme faite ou s'écarte. « Déjà présent » et « déjà absent » n'y sont pas
proposés.

### Le dossier

`CaseKind` et `PlanKind` gagnent aussi `CUSTOM`. Un dossier libre naît confirmé, comme une arrivée. Il ne
connaît ni la veille ni la candidature.

Le dossier fige à l'ouverture ce qui a été choisi :

- la référence du modèle et son nom ;
- la startup quittée et la startup rejointe, si le modèle en a besoin ;
- les profils choisis et les accès cochés parmi les leurs ;
- les scopes laissés à choisir ;
- les accès à retirer.

Ces choix entrent dans le recalcul de l'empreinte. Les étapes se relisent sur le modèle tant que le plan
est un brouillon, comme pour une arrivée. Un modèle supprimé interdit le recalcul de ses dossiers. Leur
plan courant reste exécutable jusqu'à sa péremption.

Une personne a au plus un dossier vivant par sens système, et au plus un par modèle libre.

### Le retrait

**Chaque retrait se valide avant la confirmation du plan.** L'écran propose les accès constatés
rattachés à la startup quittée, au sens de l'ADR-0004. Rien n'est coché d'avance. Un accès sans
rattachement s'ajoute à la main depuis la liste des accès de la personne.

**Un modèle libre ne retire que l'accès choisi.** Le contrat de connecteur gagne une fonction
facultative, symétrique de `planifierOctroi` :

```ts
planifierRetrait?: (acces: ObservedAccess, subject: SubjectRef) => readonly PlannedStep[];
```

Sans elle, l'accès sort en étape manuelle qui nomme la ressource et le compte. `plan` n'est jamais appelé
en `revoke` depuis un modèle libre, son périmètre étant le système entier.

Une propriété se transfère et ne se retire pas. Un retrait qui solde un octroi antérieur reprend sa clé
d'engagement, pour que le départ suivant ne le voie plus ouvert.

### La coexistence avec un départ

Un dossier libre suit la règle du geste hors dossier (`src/lib/geste.ts:84`). Tant qu'un départ est
ouvert, il ne s'ouvre pas, ne se confirme pas et ne s'exécute pas. Un départ s'ouvre même si un dossier
libre est en cours, et l'écran invite à annuler ce dernier.

Le geste hors dossier reste en place pour ouvrir un accès isolé.

### Les constats

`OVERDUE_MANUAL_ACTION` lit le sens de l'étape au lieu de celui du dossier
(`src/lib/sync/constats.ts:530`). Un retrait ciblé se compare à la ressource visée. Le compte peut
rester présent ailleurs sur le même système.

Un plan libre exécuté n'éteint ni un constat d'arrivée ni un constat de départ.

### Ce qui ne change pas

L'audit avant l'action, `ACTIONS_ENABLED`, l'empreinte, la péremption à sept jours, les validations et
les droits des délégués s'appliquent à un plan libre sans exception.

### Justification

`PlanStep` porte déjà le sens par ligne. La décision étend ce choix aux modèles et retire les lectures du
sens sur le dossier. Un seul mécanisme sert les trois cas, et les règles propres au départ restent
attachées au départ.

## Options envisagées

### Garder deux modèles, et traiter un changement d'équipe par un départ puis une arrivée

Écartée. Un départ retire tous les accès, y compris ceux que la personne garde. L'arrivée suivante
devrait les rouvrir.

### Ajouter un genre par cas

Écartée. « Changement d'équipe », « congé long » et les suivants demanderaient chacun une migration et
une livraison. Un modèle libre se crée dans l'outil.

### Remplacer l'arrivée et le départ par des modèles libres

Écartée. Le retrait de tous les accès constatés, les états propres au départ et les constats
s'appuient sur ces deux genres. Un modèle que l'on peut supprimer ne porte pas ces garanties.

### Limiter les modèles libres à des étapes manuelles

Écartée. L'outil connaît déjà les accès à ouvrir et à retirer. Les recopier dans un texte perdrait la
collecte et la clé d'engagement.

### Appeler le retrait existant des connecteurs

Écartée. Appliqué à un changement d'équipe, il sortirait la personne de l'organisation GitHub ou du
workspace Notion.

### Réserver les modèles libres à l'incubateur

Écartée. Les startups et les profils complètent déjà l'arrivée et le départ. Les exclure des modèles libres
donnerait deux constructions différentes.

### Ouvrir d'office les accès des profils

Écartée. À l'arrivée, la personne n'a encore aucun accès. Dans les autres cas elle en a déjà une partie, et
l'opérateur choisit ceux qui manquent.

### Laisser une startup créer ses propres modèles libres

Reportée. Personne ne l'a demandé. `ownerKey` permet de l'ajouter plus tard.

## Conséquences

### Positives

- **Un changement d'équipe se prépare dans un seul plan**, entrées et sorties ensemble.
- **Un nouveau cas ne demande plus de code.**
- **Les retraits ciblés deviennent possibles**, un connecteur après l'autre.

### Négatives

- **L'ADR-0003 avait refusé un troisième genre de dossier.** Il évitait une machine à états et une
  migration pour un geste d'une ligne. Un modèle libre porte plusieurs étapes, des délais et une
  clôture, donc un dossier. Le refus reste valable pour le geste isolé.
- **La migration ajoute une valeur à trois énumérations.** PostgreSQL ne sait pas les retirer sans
  recréer le type.
- **Les premiers retraits ciblés seront manuels**, sauf sur Scalingo.
- **Une proposition de retrait vaut ce que valent les rattachements.** Une ressource non rattachée ne se
  propose pas.
- **Les plans en cours seront à recalculer** si le sens d'une de leurs étapes est corrigé.

### Livraison

1. Sens porté par l'étape. Migration des 34 étapes avec le sens de leur modèle, lecture du sens sur
   l'étape pour le pointage et les constats. Les arrivées et les départs gardent le même plan.
2. Modèles libres à étapes manuelles : écran `/modeles`, compléments des startups et des profils, dossier
   libre, bouton « Appliquer un modèle » sur la fiche d'une personne.
3. Accès de connecteurs dans les modèles libres : octrois, accès des profils, choix des retraits,
   `planifierRetrait` et sa version Scalingo.
4. Équipes GitHub, à l'octroi et au retrait.

Chaque lot se livre seul. Le deuxième permet déjà de préparer un changement d'équipe à la main.

### Passages d'architecture à amender

À reprendre dans `docs/architecture.md` avec le lot qui les rend faux :

- §3.4, « Un dossier porte un sens, l'arrivée ou le départ, et c'est le seul modèle des deux » (l. 536) ;
- §3.4, « Les états admis dépendent du sens » (l. 540), qui gagne le dossier libre ;
- §3.4, « Un seul dossier vivant par personne et par sens » (l. 549) ;
- §3.4, « Il réunit quatre origines » (l. 592), et le sens de l'intent choisi par le type de plan ;
- §4, « Le sens du dossier décide de ce qui la dément » (l. 831) ;
- §4, « Aucun ne coupe un accès hors d'un dossier de départ » (l. 884) ;
- §5, le contrat de connecteur, qui gagne `planifierRetrait` ;
- §6, « La symétrie livrée est celle du dossier et du plan, un seul modèle » (l. 1368).

## Liens

- `docs/architecture.md` §3.4, §4, §5 et §6
- ADR-0003, geste hors dossier et clé d'engagement
- ADR-0004, rattachement d'une ressource collectée à une startup
- ADR-0005, profils cumulables et champs d'étape
