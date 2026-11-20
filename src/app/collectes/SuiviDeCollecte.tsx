"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Assez court pour suivre un système qui se lit en quelques secondes. */
const INTERVALLE_MS = 3_000;

/**
 * Relit l'écran tant qu'une collecte tourne, et s'arrête dès qu'elle est finie : c'est
 * le serveur qui dit si elle tourne, à chaque relecture.
 */
export function SuiviDeCollecte({ actif }: { actif: boolean }) {
  const router = useRouter();

  useEffect(() => {
    if (!actif) {
      return;
    }
    const minuterie = setInterval(() => router.refresh(), INTERVALLE_MS);
    return () => clearInterval(minuterie);
  }, [actif, router]);

  return null;
}
