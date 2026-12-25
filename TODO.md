# TODO - liste des features qui seraient intéressantes à ajouter à l'application

_document fourni pas l'utilisateur_

- [x] Améliorer le tableau de bord (PR 47)
    - pour montrer le nombre d'opérations (journal), le nombre de personnes, de comptes etc.
    - pour permettre aux connecteurs d'exposer des stats spécifiques
    - donner des infos sur les dernières collectes

## Personnes
- [x] Pouvoir éditer une fiche créée manuellement
- [x] (1.) Pouvoir rattacher une personne créée manuellement à une startup. Use case : il est possible d'avoir des personnes externe qui participent à une startup via contribution (compte guest Notion dédié pour une startup, team flagguée "externe" sur Github, etc.) mais elle n'auront jamais de compte Espace Membre.
- [x] Ajouter un type de rattachement "Manuel Hors Incubateur" et "Manuel Incubateur", pour distinguer les personnes créées manuellement et celles créées par collecte
    - il est possible d'ajouter une personne manuellement et rattachée à l'incubateur (cf 1.)

## Startup
- [x] Avoir une page startup pour lister les membres, les comptes (PR 43)

## Chantiers repérés en séance (18 août 2026)

_ajoutés par Claude. Les références ont un plan d'implémentation, `docs/plans/#16_references.md`,
la couverture n'en a pas._

### Brancher les références
Livrées dans #16 : le repreneur d'un transfert Scalingo (PR 134), la capacité de lire les objets
possédés (PR 132), le schéma de `Reference`, rattachée au compte qui possède l'objet, le socle qui
les collecte sous leur propre garde-fou, la lecture des dépôts GitHub avec les références dans le
plan de départ, et l'écran des objets possédés. Une référence est un objet possédé, ni accès ni
révocable (une page, un dépôt), qui appelle `ARCHIVE`, `TRANSFER` ou `KEEP` au départ de son
auteur, et non une suppression. Notion par connexion interne suit dans #149, faute de jeton.

### Étendre la couverture au-delà de GitHub, Notion et Scalingo
La valeur de l'outil est proportionnelle au nombre de systèmes couverts, pas à la finesse avec
laquelle on en traite un. Huit connecteurs existent, `github`, `notion` par SCIM, `scalingo`, `monservicesecurise`, en
lecture seule et sans les contributeurs, que son API ne liste pas, `scaleway`, sur les comptes et les
applications de l'organisation et leurs groupes, puis `grafana`, sur les comptes de l'organisation et leurs équipes, `vaultwarden`,
sur les membres de l'organisation, et `teams-o365`, sur les membres de l'équipe Teams que son bot relève. Ces trois
derniers lisent, et demandent le retrait à la main à chaque départ.
Restent Notion par jeton de session, dont `.env.example` porte déjà les variables, puis `notion-trombi`,
au catalogue de `docs/architecture.md` §5.8. Un système entièrement manuel est un
connecteur de plein droit, `probe` et `plan` étant les seules méthodes obligatoires du contrat : il
suffit qu'il sache dire quoi faire à la main, avec le lien et le critère de complétion.
