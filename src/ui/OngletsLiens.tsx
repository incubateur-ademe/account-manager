"use client";

import { MainNavigation } from "@codegouvfr/react-dsfr/MainNavigation";

import style from "./OngletsLiens.module.css";

export interface OngletLien {
  libelle: string;
  href: string;
  actif: boolean;
}

/**
 * Les rubriques d'une fiche, quand chacune est une adresse.
 *
 * La navigation du système de design et non ses onglets : ceux-ci sont des boutons qui
 * basculent un panneau dans la page, sans adresse à ouvrir dans un autre onglet du
 * navigateur ni à mettre en favori, et leur conteneur rogne ce qui en dépasse, une
 * infobulle par exemple.
 *
 * `titre` nomme le repère pour un lecteur d'écran. Sans lui, le composant reprend
 * « Menu principal », que l'en-tête porte déjà.
 */
export function OngletsLiens({
  titre,
  onglets,
}: {
  titre: string;
  onglets: readonly OngletLien[];
}) {
  return (
    <MainNavigation
      className={style["onglets"]}
      aria-label={titre}
      items={onglets.map((onglet) => ({
        text: onglet.libelle,
        linkProps: { href: onglet.href },
        isActive: onglet.actif,
      }))}
    />
  );
}
