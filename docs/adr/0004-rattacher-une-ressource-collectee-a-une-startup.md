# ADR-0004 : rattacher une ressource collectée à une startup

## Statut

Accepted

Date : 2026-11-20

## Contexte

L'état des lieux se lit aujourd'hui par personne : la fiche d'un membre dit ce qu'il tient sur
chaque système. Il ne se lit pas par startup. Pour dire qui a accès aux applications et aux équipes
d'une startup, le CTO tient une table à la main dans Notion, qui diverge du réel dès qu'on
l'oublie.

### Ce que le code dit déjà

**Rien ne relie une ressource à une startup.** `Resource` porte `provider`, `externalId`, `label`,
`url` et `parentId` (`prisma/schema.prisma:302`), et `Startup` n'a aucune relation. La colonne
« Accès » de la fiche startup montre tous les accès de chaque membre, ceux d'une autre startup
compris.

**Aucun des systèmes lus ne le dit non plus.** Un projet Scalingo n'est pas une startup
(`docs/plans/#99_administrer-les-droits-scalingo.md:14`), et une équipe GitHub en porte le nom
quand ses créateurs y ont pensé. Le plan #99 concluait déjà qu'y répondre « demanderait un axe de
rattachement que personne n'a encore décidé de constater ni de déclarer » (l. 2588-2594).

**La ressemblance a déjà une doctrine.** Un compte rapproché par `HEURISTIC` alimente une file de
rattachement manuel et ne produit jamais de révocation (`src/core/rapprochement.ts:23`).

### Contraintes

- Une trace décidée ne vit pas dans les tables du constaté (ADR-0003). La collecte réécrit
  `Resource` à chaque passage.
- La configuration porte des règles, la base porte les faits et les décisions
  (`docs/architecture.md` §3.5).
- La contenance n'a qu'un niveau, tenu par la collecte (`prisma/schema.prisma:319-322`).
- Rien ne se déclare à la main côté accès pour l'instant : une startup tire ses accès de la
  collecte.

## Décision

**Rattacher une ressource à une startup est une décision d'opérateur, rangée dans sa propre table,
`ResourceAssignment`.** Elle porte la ressource, le `ghid`, l'auteur et la date. Elle se ferme au lieu
de se supprimer, comme `StartupAssignment`.

**Un contenant rattaché couvre ses contenus**, y compris ceux que la collecte découvre après le
rattachement. Rattacher un projet Scalingo suffit pour ses applications à venir.

**Le nom de la startup produit des suggestions, jamais un rattachement.** Une ressource dont un mot
du libellé commence par un mot de quatre lettres au moins, pris dans le nom ou le `ghid` de la
startup, est proposée. Un opérateur la confirme.

### Justification

- Une table à part survit à la collecte, comme `StartupAssignment` survit à `Person.startups`.
- Couvrir par le contenant fait un geste par projet plutôt qu'un par application, et une
  application créée plus tard ne passe pas sous le radar.
- Une ressource rattachée à tort ferait marquer « hors équipe » des personnes qui n'ont rien à voir
  avec la startup, sur l'écran même qui sert à repérer les accès de trop. Confirmer les
  suggestions d'une startup tient en un clic, une fois, pour une vingtaine de startups.
- Fermer plutôt que supprimer garde la date jusqu'à laquelle une ressource comptait dans une
  startup.

## Options envisagées

### Une colonne `Resource.startupGhid`

Écartée. C'est le moins de code. Mais elle met une décision dans une table du constaté, que la
collecte devrait apprendre à ne pas écraser. Elle borne aussi une ressource à une seule startup,
et ne garde aucun historique.

### Des motifs par startup dans la configuration

Écartée. Un motif comme `tacct*` couvrirait les ressources futures sans geste. Mais c'est une règle
que personne ne relit : elle rattache en silence la prochaine ressource qui lui ressemble, ce que
la doctrine de la ressemblance refuse. Le cas des ressources futures est déjà couvert pour
Scalingo par le contenant.

### Le rattachement automatique par le nom

Écartée pour la même raison. Une ressemblance n'est pas une preuve : « Mon espace collectivité »
ressemble à « Espace incubateur » sans rien partager avec lui.

### Ne rien faire

Écartée. La vue par startup resterait à reconstruire à la main, hors de l'outil.

## Conséquences

### Positives

- Chaque startup a sa page de services, remplie par la collecte : qui tient chaque équipe et
  chaque application, avec quel rôle.
- Une personne hors de l'équipe sur une ressource de la startup se voit, et c'est le signal de
  sécurité recherché.
- Ni `Resource` ni la collecte ne changent.

### Négatives

- **Un état décidé de plus**, qu'aucun connecteur ne redevine. Il entre dans le périmètre de
  sauvegarde critique, et le journal le reconstitue : rattacher et détacher y laissent chacun une
  trace nominative.
- **Une équipe GitHub nouvelle demande un geste.** La contenance GitHub va de l'organisation aux
  équipes, et rattacher l'organisation ferait compter tout l'incubateur dans une startup.
- **Une ressource disparue reste rattachée.** `Resource` n'a pas de `vanishedAt` (ADR-0002) : ses
  accès disparaissent avec la collecte, et elle s'affiche sans accès.
- **Seuls les opérateurs rattachent.** Ouvrir le geste aux membres d'une startup demandera un droit
  nouveau.
- **Notion n'a rien à rattacher.** Ses accès se posent sur la ressource « tout le système », et un
  espace propre à une startup demanderait son propre jeton SCIM.

## Liens

- `docs/architecture.md` §3.3 (décidé), §3.5 (reconstructibilité)
- ADR-0002 (une ressource n'a pas de `vanishedAt`), ADR-0003 (une trace décidée hors du constaté)
- `docs/plans/#99_administrer-les-droits-scalingo.md`, l. 2588-2594
