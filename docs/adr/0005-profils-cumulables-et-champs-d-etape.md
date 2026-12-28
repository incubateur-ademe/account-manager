# ADR-0005 : cumuler les profils et compléter les étapes

## Statut

Accepted

Date : 2026-12-28

## Contexte

L'incubateur tient sa liste d'accueil et de départ dans Notion. La reprendre dans l'outil demande
trois choses que le modèle de plan ne sait pas porter : des étapes propres à un métier, des étapes
réparties sur plusieurs semaines, et des étapes confiées à d'autres que l'opérateur.

### Ce que le code dit déjà

**Un dossier porte un seul profil, et seulement à l'arrivée.** `AccessCase.profileKey` est une clé
unique et nullable (`prisma/schema.prisma:538`), et l'ouverture ne la lit que pour une arrivée
(`src/app/dossiers/actions.ts:28`).

**Un profil ne porte que des accès.** `profileSchema` tient `key`, `label` et `accesses`
(`src/core/policy.ts:101`). Les étapes viennent des modèles de l'incubateur et des startups, rangés
par `ownerKey` et par sens (`prisma/schema.prisma:846`).

**Une étape n'a ni date, ni responsable, ni nature.** `PlanTemplateStep` porte un titre, une marche à
suivre, un lien, un critère, une saisie, un risque et deux rôles (`prisma/schema.prisma:873`).
`expectedActor` distingue l'opérateur de la personne concernée, sans dire quel opérateur.

**Une startup complète déjà sans modifier.** Ses étapes s'ajoutent quand `startupsMayExtend` est vrai,
et un doublon perd face à l'incubateur (`src/core/plan.ts:204`).

**La date d'effet d'une arrivée est toujours vide.** L'ouverture ne calcule une échéance que pour un
départ (`src/app/dossiers/actions.ts:28`).

**Un plan vaut sept jours, même confirmé.** `VALIDITE_JOURS` vaut 7 (`src/lib/dossier.ts:54`), et
l'exécution refuse un plan périmé (`src/lib/execution.ts:396`). Seul un brouillon se recalcule
(`src/core/dossier.ts:680`), et une étape ne se pointe que sur un plan confirmé
(`src/core/dossier.ts:172`). Un départ préparé dix jours à l'avance doit donc être confirmé à J-10
pour cocher sa première étape, et ses retraits automatiques ne peuvent plus partir le jour J.

### Contraintes

- L'outil est en préproduction. Aucun plan en vol n'est à préserver, et une empreinte peut bouger.
- Le dépôt est public. Aucun nom ni adresse de responsable n'y entre.
- Les accès à retirer viennent de la collecte, jamais d'un profil.
- La politique porte les règles, la base porte les faits et les décisions
  (`docs/architecture.md` §3.5).

## Décision

**Un dossier porte zéro, un ou plusieurs profils, à l'arrivée comme au départ. Un profil ajoute des
accès et des étapes. Il ne retire et ne modifie rien.**

### Le profil de base

Le modèle de l'incubateur, déjà en place, tient les étapes communes à tout le monde. Aucun modèle
d'étapes « membre » ne se crée à côté.

Les accès communs vont dans un profil de la politique marqué `base: true`. Il s'applique à toute
arrivée sans être proposé au choix. La politique en accepte un au plus et refuse le second au
chargement. Sans profil de base, une arrivée se comporte comme aujourd'hui.

### Les étapes d'un profil

Elles vivent en base, dans `PlanTemplate`, sous le propriétaire réservé `*profil:<clé>`. Un profil a
un modèle d'arrivée et un modèle de départ, saisis sur le même écran que ceux de l'incubateur. Ses
accès restent dans la politique.

L'ordre d'assemblage devient :

1. incubateur ;
2. profils, par ordre de clé ;
3. startups, par ordre de `ghid` ;
4. connecteurs.

Le premier arrivé gagne toujours, et l'écarté reste affiché. `startupsMayExtend` ne concerne pas les
profils. Une étape de profil au même titre qu'une étape de l'incubateur est donc écartée comme
doublon.

### Les profils sur le dossier

`profileKeys`, une liste de clés triée et sans doublon, remplace `profileKey`. La migration recopie la
clé existante dans la liste. La liste se fige à l'ouverture, comme la clé aujourd'hui.

- **À l'arrivée**, l'opérateur coche les profils complémentaires. Le profil de base est figé avec eux.
- **Au départ**, l'écran propose les profils de la dernière arrivée close. Sans arrivée connue,
  l'opérateur les choisit. Ils n'apportent que des étapes.
- **Quand une fin de mission ouvre le départ depuis la fiche d'une startup**, la même proposition
  s'applique.

Deux profils qui donnent le même accès produisent une seule étape, avec l'échéance la plus courte.
Deux rôles différents sur un même système produisent deux étapes, visibles à la confirmation.

### Les nouveaux champs d'étape

| Champ | Valeur | Défaut |
|---|---|---|
| Délai | jours calendaires avant ou après la date d'effet | aucun |
| Responsable | nom d'une fonction, en texte libre | l'opérateur |
| Nature | geste, notification ou vérification | geste |
| Remplacée par | ce qui rendra l'étape inutile | aucun |

- **Le délai trie et signale, il ne bloque rien.** Une étape se pointe avant comme après son jour.
  L'échéance se calcule à l'affichage, à partir de la date d'effet du dossier.
- **Le responsable est une fonction, pas un droit.** `expectedActor` décide toujours qui peut pointer.
- **Une notification envoyée ne solde pas l'étape.** L'étape se solde quand quelqu'un constate que la
  demande est faite. L'envoi de mails n'est pas dans cette décision.
- **« Remplacée par » marque une étape temporaire.** Le champ reste sur le modèle et sert à lister ce
  qu'il reste à automatiser. Il n'entre pas dans le plan.

Délai, responsable et nature se figent dans les paramètres de l'étape, et donc dans l'empreinte.

### La date d'effet d'une arrivée

L'ouverture d'une arrivée demande une date, facultative. Sans elle, les étapes s'affichent dans leur
ordre, sans échéance. Elle se corrige tant que le dossier est ouvert.

### La reprise d'un plan confirmé et périmé

Un plan de dossier confirmé, puis périmé ou obsolète, se reprend. La reprise calcule un nouveau
brouillon et reporte les étapes de modèle déjà soldées dont le contenu n'a pas bougé. Les étapes de
connecteur repartent de la dernière collecte. Le brouillon se confirme avant toute exécution.

Une étape d'octroi qui porte une clé d'engagement fait exception. Ce qu'elle ouvre, un jeton
Scalingo par exemple, n'apparaît dans aucune collecte et ne se révoque pas. Elle se reporte quand le
geste a été fait, écarté, ou a échoué sans nouvel essai possible, tant que son terme n'est pas passé
et que ses paramètres n'ont pas changé. Le terme d'origine est conservé.

Un dossier dont un plan a été confirmé ne s'annule plus, même après une reprise.

Le report compare la clé d'idempotence sans son suffixe de plan, puis les paramètres. Il garde
l'auteur et la date du pointage d'origine. Une étape modifiée entre-temps revient à faire.

Les sept jours ne changent pas. Un départ préparé à J-10 se confirme deux fois, dont une juste avant
les retraits.

### Justification

- **Ajouter seulement** rend le résultat lisible sans simuler des priorités entre profils. Une étape
  qu'un métier ne doit pas avoir se place dans les profils des autres métiers.
- **Les accès dans la politique, les étapes en base** suit le partage déjà en place. Une étape se
  corrige sans déploiement, un accès passe par une relecture.
- **La reprise lève la raison du refus actuel.** `peutRecalculer` protège les pointages, et la reprise
  les conserve.
- **Une seconde confirmation avant les retraits** fait relire des accès constatés la même semaine.

## Options envisagées

### Un profil qui modifie ou retire des étapes

Écartée. Deux profils cumulés pourraient se contredire, et il faudrait une règle de priorité. Les 34
étapes du brouillon s'expriment toutes par ajout.

### Les étapes de profil dans le fichier de politique

Écartée. Chaque correction de texte demanderait un déploiement, et l'incubateur aurait deux endroits
où écrire des étapes.

### Un modèle « membre » distinct de celui de l'incubateur

Écartée. Les deux s'appliqueraient à tout le monde, et personne ne saurait où ranger une étape.

### Une table de liaison entre dossiers et profils

Écartée. Un profil vit dans la politique et n'a pas de ligne en base à laquelle se lier.

### Allonger la validité d'un plan

Écartée. À trente jours, un retrait s'exécuterait sur des accès constatés un mois plus tôt.

### Deux plans par dossier, préparation puis retraits

Écartée. Un index unique partiel n'admet qu'un plan courant par dossier (`docs/architecture.md`
§3.4), et les écrans ne lisent que le dernier (`src/app/dossiers/[id]/page.tsx:244`). La reprise donne
le même résultat sans y toucher.

### Une liste fermée de responsables dans la politique

Reportée. L'envoi de mails aura besoin d'associer une fonction à une adresse. La liste se décidera
avec lui, dans la configuration privée.

## Conséquences

### Positives

- **Le modèle de l'incubateur se saisit en entier**, étapes de métier comprises.
- **Un départ long redevient exécutable**, et tout plan confirmé puis périmé retrouve une issue.
- **Le reste à automatiser se lit dans l'outil**, par le champ « remplacée par ».
- **Aucun mécanisme nouveau ne prolonge un dossier.** La clôture attend déjà que chaque étape soit
  soldée. Une étape à J+7 garde le dossier ouvert.

### Négatives

- **Un départ ouvert plus longtemps bloque plus longtemps les gestes hors dossier** sur la personne
  (`src/lib/geste.ts:86`).
- **Le constat d'arrivée reste ouvert plus longtemps**, seul un plan entièrement exécuté l'éteignant
  (`src/lib/sync/constats.ts:409`).
- **Renommer la clé d'un profil détache ses étapes.** L'écran des modèles liste les propriétaires que
  la politique ne connaît plus.
- **Le responsable en texte libre peut s'écrire de deux façons.** La saisie propose les valeurs déjà
  employées.
- **Un connecteur peut écarter un accès de trop.** L'octroi Notion porte une clé par personne, sans le
  détail demandé (`src/connectors/notion.ts:447`). Un profil qui ajouterait un groupe Notion devra
  d'abord affiner cette clé.

### Livraison

1. Reprise d'un plan confirmé et périmé.
2. Champs d'étape et date d'effet d'une arrivée.
3. Profils cumulables, `profileKeys` et profil de base.

La reprise passe en premier. Les délais rendront courants les dossiers de plus de sept jours, qui
restent sans issue tant qu'elle n'existe pas.

### Passages d'architecture à amender

À reprendre dans `docs/architecture.md` avec le lot qui les rend faux :

- §3.4, `profileKey` sur le dossier, qui devient une liste ;
- §3.4, « Il réunit trois origines », qui passent à quatre ;
- §6, « Un profil est un ensemble d'accès associé à un rôle », qui gagne des étapes ;
- §6, « L'arrivée et le départ ne sont pas symétriques », qui reste vrai pour les accès seulement ;
- §3.4, « le recalcul n'étant ouvert qu'à un brouillon » (l. 636), que la reprise élargit aux plans
  de dossier confirmés.

## Liens

- `docs/architecture.md` §3.4, §3.5 et §6
- ADR-0001, configuration à trois niveaux
- ADR-0003, geste hors dossier et clé d'engagement
