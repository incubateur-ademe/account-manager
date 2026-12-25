import type { Connector } from "@/core/connector";
import type { ExamenDeScope, SystemeOffrantOctroi } from "@/core/octroi";
import { configurationDe } from "@/lib/configuration-connecteur";

import { CONTRAT_GITHUB, type ConfigGithub, creerGithub, examinerScopeGithub } from "./github";
import { grafana } from "./grafana";
import { monservicesecurise } from "./monservicesecurise";
import { notion } from "./notion";
import { scaleway } from "./scaleway";
import { examinerScopeScalingo, scalingo } from "./scalingo";
import { teams } from "./teams";
import { vaultwarden } from "./vaultwarden";

const configGithub = () => configurationDe<ConfigGithub>(CONTRAT_GITHUB);

/**
 * Les connecteurs se déclarent ici et nulle part ailleurs. La valeur de cet outil
 * tient au nombre de systèmes couverts : les énumérer en un seul endroit est ce qui
 * permet de les montrer tous, y compris ceux dont aucune voie automatique n'existe.
 *
 * C'est aussi ici que chacun reçoit sa configuration, sous une forme paresseuse :
 * la politique n'est lue qu'au premier connecteur qui s'en sert.
 */
export const CONNECTEURS: readonly Connector[] = [
  creerGithub(configGithub),
  notion,
  scalingo,
  monservicesecurise,
  scaleway,
  grafana,
  vaultwarden,
  teams,
];

/**
 * Ce que chaque connecteur sait des scopes qu'un profil lui adresse et qui ne tient
 * pas dans son contrat, lequel est statique quand la configuration ne l'est pas. Un
 * connecteur absent de ce dictionnaire n'a rien à ajouter au verdict de son schéma.
 */
const EXAMENS: Readonly<Record<string, (scope: unknown) => ExamenDeScope>> = {
  github: (scope) => examinerScopeGithub(configGithub().organisations)(scope),
  scalingo: examinerScopeScalingo,
};

/**
 * Le catalogue que `verifierProfils` attend, assemblé depuis le registre : la fonction
 * est pure et ne connaît ni les connecteurs ni la politique, c'est ici qu'ils se
 * rencontrent.
 */
export function catalogueDOctroi(): readonly SystemeOffrantOctroi[] {
  return CONNECTEURS.map(({ contract }) => {
    const examinerScope = EXAMENS[contract.key];

    return {
      key: contract.key,
      scopeSchema: contract.scopeSchema,
      octroiDeclare: contract.capabilities.grant !== undefined,
      ...(examinerScope ? { examinerScope } : {}),
    };
  });
}

export function connecteur(key: string): Connector | undefined {
  return CONNECTEURS.find((candidat) => candidat.contract.key === key);
}

/** Ceux qu'une collecte lit, dans l'ordre du registre. `null` les retient tous. */
export function connecteursRetenus(systemes: readonly string[] | null): readonly Connector[] {
  return systemes === null
    ? CONNECTEURS
    : CONNECTEURS.filter(({ contract }) => systemes.includes(contract.key));
}

/**
 * Faux pour un système dont le contrat déclare `accesNonLus` : sa collecte réussie ne dit
 * rien des comptes, et le ranger parmi les systèmes lus ferait lire son silence comme
 * « aucun compte ». Vrai pour une clé hors du registre, qui garde le sens qu'elle avait.
 */
export function lisLesComptes(key: string): boolean {
  return connecteur(key)?.contract.accesNonLus === undefined;
}

/**
 * Les systèmes sous lesquels un compte machine peut se ranger, et leur nom d'affichage.
 * Assemblé depuis le registre plutôt que saisi : un système ajouté doit pouvoir accueillir
 * un compte de service sans qu'on y pense, et un système retiré ne doit pas laisser une
 * liste déroulante proposer ce que plus rien ne sert.
 */
export function systemesQuiAccueillentUnCompteMachine(): readonly {
  key: string;
  label: string;
}[] {
  return CONNECTEURS.map(({ contract }) => ({ key: contract.key, label: contract.label }));
}
