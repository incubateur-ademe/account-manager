"use client";

import { Header } from "@codegouvfr/react-dsfr/Header";
import { usePathname } from "next/navigation";
import type { JSX } from "react";
import { BasculeModeAide } from "@/ui/ModeAide";

interface Lien {
  text: string;
  href: string;
}

interface Groupe {
  text: string;
  liens: readonly Lien[];
}

export type EntreeDeMenu = Lien | Groupe;

/*
 * L'état des lieux d'abord : l'équipe, startups puis personnes, et ce que chaque système porte. Le
 * reste se range derrière trois menus. Treize entrées à plat rendaient l'en-tête illisible, et un
 * clic de plus vers ce qu'on ne consulte qu'en le cherchant coûte moins que ce bruit sur chaque
 * écran.
 */
export const MENU_OPERATEUR: readonly EntreeDeMenu[] = [
  { text: "Tableau de bord", href: "/" },
  {
    text: "Équipes",
    liens: [
      { text: "Startups", href: "/startups" },
      { text: "Personnes", href: "/personnes" },
    ],
  },
  { text: "Systèmes", href: "/systemes" },
  {
    text: "Écarts",
    liens: [
      { text: "Constats", href: "/constats" },
      { text: "Comptes isolés", href: "/comptes-isoles" },
      { text: "Comptes de service", href: "/comptes-de-service" },
      { text: "Objets possédés", href: "/objets-possedes" },
    ],
  },
  {
    text: "Arrivées et départs",
    liens: [
      { text: "Dossiers", href: "/dossiers" },
      { text: "Modèles", href: "/modeles" },
    ],
  },
  {
    text: "Administration",
    liens: [
      { text: "Collectes", href: "/collectes" },
      { text: "Journal", href: "/journal" },
      { text: "Configuration", href: "/configuration" },
    ],
  },
];

/**
 * Ce qu'un non-opérateur voit du menu, et c'est tout ce qu'il en voit. Les entrées de
 * l'équipe transverse le rejetteraient une par une tout en lui apprenant de quoi l'outil
 * est fait.
 */
const MENU_PARTICIPANT: readonly EntreeDeMenu[] = [{ text: "Mon espace", href: "/moi" }];

export function Navigation({
  operateur = false,
  deconnexion,
}: {
  operateur?: boolean;
  deconnexion?: JSX.Element;
}) {
  const pathname = usePathname();

  // Sur la page de connexion, proposer un menu vers des écrans protégés reviendrait
  // à inviter à cliquer sur des liens qui renvoient ici.
  const surConnexion = pathname === "/login";
  const menu = surConnexion ? [] : operateur ? MENU_OPERATEUR : MENU_PARTICIPANT;
  // Le bloc-marque suit la même règle que le menu, `surConnexion` compris : le laisser
  // sur la racine reproduirait une fois le rejet que la réduction du menu évite partout
  // ailleurs, et hors session `operateur` dit « inconnu » plutôt que « participant ».
  const accueil = surConnexion ? "/login" : operateur ? "/" : "/moi";

  const estActif = (href: string): boolean =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <Header
      brandTop={
        <>
          Incubateur
          <br />
          ADEME
        </>
      }
      homeLinkProps={{ href: accueil, title: "Accueil du gestionnaire de comptes" }}
      serviceTitle="Gestionnaire de comptes"
      serviceTagline="Donner et retirer des accès, avec une trace"
      quickAccessItems={
        surConnexion || !deconnexion ? [] : [<BasculeModeAide key="aide" />, deconnexion]
      }
      navigation={menu.map((entree) =>
        "liens" in entree
          ? {
              text: entree.text,
              isActive: entree.liens.some((lien) => estActif(lien.href)),
              menuLinks: entree.liens.map((lien) => ({
                text: lien.text,
                linkProps: { href: lien.href },
                isActive: estActif(lien.href),
              })),
            }
          : {
              text: entree.text,
              linkProps: { href: entree.href },
              isActive: estActif(entree.href),
            },
      )}
    />
  );
}
