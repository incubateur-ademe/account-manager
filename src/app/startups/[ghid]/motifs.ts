import type { MotifDAction } from "@/app/personnes/[username]/motifs";
import type { RiskLevel } from "@/generated/prisma/enums";
import { SEVERITE_CONSTAT } from "@/ui/severites";

/** L'ancre du tableau des anciens qui gardent un accès, que le motif désigne. */
export const ANCRE_ANCIENS = "anciens-avec-acces";

const GRAVITES: readonly RiskLevel[] = ["HIGH", "MEDIUM", "LOW"];

const s = (nombre: number): string => (nombre > 1 ? "s" : "");

/**
 * Ce qui appelle un geste sur une startup, et rien d'autre. Chaque motif porte un fait
 * que le tableau des membres ne montre pas d'un regard, ou qui se traite sur un autre
 * écran. Une startup sans écart ne rend aucun motif, et le bloc ne paraît pas.
 */
export function motifsDeLaStartup(entree: {
  ghid: string;
  horsEquipe: number;
  isoles: number;
  anciensAvecAcces: number;
  constats: {
    personnes: number;
    types: readonly { titre: string; nombre: number }[];
    gravites: readonly RiskLevel[];
  };
  incertains: number;
}): MotifDAction[] {
  const { ghid, horsEquipe, isoles, anciensAvecAcces, constats, incertains } = entree;
  const motifs: MotifDAction[] = [];

  const etrangers = [
    ...(horsEquipe > 0 ? [`${horsEquipe} personne${s(horsEquipe)} hors de l'équipe`] : []),
    ...(isoles > 0 ? [`${isoles} compte${s(isoles)} isolé${s(isoles)}`] : []),
  ];
  if (etrangers.length > 0) {
    motifs.push({
      cle: "hors-equipe",
      severite: "warning",
      titre: `${etrangers.join(" et ")} ${horsEquipe + isoles > 1 ? "ont" : "a"} accès à ses services.`,
      description: "",
      lien: {
        href: `/startups/${encodeURIComponent(ghid)}/services`,
        libelle: "Voir ses services",
      },
    });
  }

  if (anciensAvecAcces > 0) {
    motifs.push({
      cle: "anciens",
      severite: "warning",
      titre: `${anciensAvecAcces} ancien${s(anciensAvecAcces)} membre${s(anciensAvecAcces)} garde${anciensAvecAcces > 1 ? "nt" : ""} des accès.`,
      description: "",
      lien: { href: `#${ANCRE_ANCIENS}`, libelle: "Voir la liste" },
    });
  }

  const total = constats.types.reduce((somme, type) => somme + type.nombre, 0);
  if (total > 0) {
    const plusGrave = GRAVITES.find((gravite) => constats.gravites.includes(gravite)) ?? "LOW";
    motifs.push({
      cle: "constats",
      severite: SEVERITE_CONSTAT[plusGrave],
      titre: `${total} constat${s(total)} ouvert${s(total)} sur ${constats.personnes} de ses membres.`,
      description: `${constats.types.map((type) => `${type.titre} (${type.nombre})`).join(", ")}.`,
      lien: { href: "/constats", libelle: "Les traiter dans la file des constats" },
    });
  }

  if (incertains > 0) {
    motifs.push({
      cle: "incertains",
      severite: "info",
      titre: `${incertains} compte${s(incertains)} de ses membres ${incertains > 1 ? "sont rattachés" : "est rattaché"} sans preuve.`,
      description: "",
      lien: { href: "/comptes-isoles", libelle: "Les confirmer dans la file des comptes isolés" },
    });
  }

  return motifs;
}
