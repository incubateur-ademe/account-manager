import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EtapeSaisie } from "@/lib/modele-plan-edition";

import { ajouterEtapeAuModele } from "./actions";

const recu = vi.hoisted(() => ({ saisies: [] as EtapeSaisie[], proprietaires: [] as string[] }));

vi.mock("@/lib/session", async () => (await import("@/test/doubles/session")).sessionDe());

vi.mock("@/lib/modele-plan-edition", () => ({
  ajouterEtape: (proprietaire: string, _moment: string, valeurs: EtapeSaisie) => {
    recu.proprietaires.push(proprietaire);
    recu.saisies.push(valeurs);
    return Promise.resolve({ ok: true });
  },
}));

function formulaire(champs: Record<string, string>): FormData {
  const donnees = new FormData();
  donnees.set("proprietaire", "*incubateur");
  donnees.set("moment", "OFFBOARDING");
  donnees.set("titre", "Signer la décharge");
  donnees.set("critere", "La décharge signée est au dossier.");
  donnees.set("nature", "ACTION");
  donnees.set("sens", "EXIT");
  donnees.set("acteur", "OPERATOR");
  for (const [nom, valeur] of Object.entries(champs)) {
    donnees.set(nom, valeur);
  }
  return donnees;
}

beforeEach(() => {
  recu.saisies.length = 0;
  recu.proprietaires.length = 0;
});

/**
 * Un formulaire est ce qu'un navigateur veut bien poster, et il se trafique. Ce qui se
 * joue ici est le sens du doute : une valeur illisible ne doit jamais retirer un
 * contrôle que quelqu'un croit avoir posé.
 */
describe("les deux rôles, tels que le formulaire des modèles les exprime", () => {
  it("refuse un rôle illisible au lieu de retomber sur un défaut, et ne fabrique rien", async () => {
    // Given un formulaire dont le champ de l'acteur porte une valeur qui n'existe pas
    const acteurInconnu = await ajouterEtapeAuModele(
      null,
      formulaire({ acteur: "PORTEUR", controleur: "" }),
    );

    // Then l'écriture est refusée, et rien n'est parti vers la base : retomber sur
    // « à l'opérateur » ferait écrire une étape que personne n'a demandée, à la
    // différence du risque, dont le défaut ne retire aucune garantie.
    expect(acteurInconnu.erreur).toContain("Acteur inconnu");
    expect(recu.saisies).toHaveLength(0);

    // Given le même formulaire, mais dont c'est le contrôleur qui est illisible
    const controleurInconnu = await ajouterEtapeAuModele(
      null,
      formulaire({ acteur: "SUBJECT", controleur: "LE_CHEF" }),
    );

    // Then refus là aussi, et c'est le refus qui compte le plus des deux : retomber en
    // silence sur « personne » retirerait le second regard sur une étape sensible sans
    // que rien ne le dise, et l'étape se solderait ensuite d'un mot.
    expect(controleurInconnu.erreur).toContain("Contrôleur inconnu");
    expect(recu.saisies).toHaveLength(0);

    // When le formulaire dit ce qu'il faut
    const posee = await ajouterEtapeAuModele(
      null,
      formulaire({ acteur: "SUBJECT", controleur: "OPERATOR" }),
    );

    // Then les deux rôles arrivent tels quels à l'écriture
    expect(posee.erreur).toBeUndefined();
    expect(recu.saisies.at(-1)).toMatchObject({ acteur: "SUBJECT", controleur: "OPERATOR" });

    // When le champ du contrôleur est vide, ce que dit l'option « personne »
    const surParole = await ajouterEtapeAuModele(
      null,
      formulaire({ acteur: "SUBJECT", controleur: "" }),
    );

    // Then l'absence de contrôleur est un choix normal et non un refus : c'est le cas
    // de tout ce qui se croit sur parole, et l'écran l'offre en premier.
    expect(surParole.erreur).toBeUndefined();
    expect(recu.saisies.at(-1)).toMatchObject({ acteur: "SUBJECT", controleur: null });
  });

  it("range l'étape sous la clé de profil exacte, et refuse un modèle non choisi", async () => {
    // Given une clé libre, dont l'espace final fait partie
    const posee = await ajouterEtapeAuModele(
      null,
      formulaire({ proprietaire: "*profil:data & ia " }),
    );

    // Then elle arrive entière à l'écriture
    expect(posee.erreur).toBeUndefined();
    expect(recu.proprietaires).toEqual(["*profil:data & ia "]);

    // When le champ caché est vide, then rien de plus ne part
    const refus = await ajouterEtapeAuModele(null, formulaire({ proprietaire: "" }));
    expect(refus.erreur).toContain("Rechargez la page");
    expect(recu.proprietaires).toHaveLength(1);
  });

  it("lit les consignes telles que saisies, et refuse un délai ou une nature illisible sans rien écrire", async () => {
    // Given un délai qui n'est pas un nombre entier de jours, puis une nature hors liste
    for (const delai of ["sept", "1.5", "1e2"]) {
      const refus = await ajouterEtapeAuModele(null, formulaire({ delai }));
      expect(refus.erreur).toContain("nombre entier de jours");
    }
    const natureInconnue = await ajouterEtapeAuModele(null, formulaire({ nature: "RAPPEL" }));

    // Then chaque refus nomme son champ, et rien n'est parti vers la base
    expect(natureInconnue.erreur).toContain("nature");

    // Then un sens illisible est refusé lui aussi : le déduire du modèle ferait passer une
    // étape d'entrée pour un retrait
    for (const sens of ["", "SORTIE"]) {
      const sensInconnu = await ajouterEtapeAuModele(null, formulaire({ sens }));
      expect(sensInconnu.erreur).toBe("Ce sens n'est pas dans la liste. Rechargez la page.");
    }
    expect(recu.saisies).toHaveLength(0);

    // When les consignes sont lisibles, avec un délai qui précède la date d'effet
    const posee = await ajouterEtapeAuModele(
      null,
      formulaire({
        delai: "-7",
        sens: "NEUTRAL",
        responsable: "Chargé de recrutement",
        nature: "NOTIFICATION",
        remplaceePar: "API de l'espace-membre",
      }),
    );

    // Then elles arrivent telles quelles à l'écriture
    expect(posee.erreur).toBeUndefined();
    expect(recu.saisies.at(-1)).toMatchObject({
      delai: -7,
      sens: "NEUTRAL",
      responsable: "Chargé de recrutement",
      nature: "NOTIFICATION",
      remplaceePar: "API de l'espace-membre",
    });

    // When les champs facultatifs sont vides
    await ajouterEtapeAuModele(null, formulaire({ delai: "", responsable: "", remplaceePar: "" }));

    // Then ils valent une absence, et non un délai de zéro jour
    expect(recu.saisies.at(-1)).toMatchObject({
      delai: null,
      responsable: null,
      remplaceePar: null,
    });
  });
});
