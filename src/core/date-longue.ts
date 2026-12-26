export interface FormatDeDate {
  format: (date: Date) => string;
  resolvedOptions: () => Intl.ResolvedDateTimeFormatOptions;
}

/** `Intl` rend « 1 mars » en français, là où l'usage veut l'ordinal pour ce seul jour. */
export function dateLongue(options: { timeStyle?: "short" } = {}): FormatDeDate {
  const intl = new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "long",
    timeZone: "Europe/Paris",
    ...options,
  });
  return {
    format: (date) =>
      intl
        .formatToParts(date)
        .map(({ type, value }) => (type === "day" && value === "1" ? "1er" : value))
        .join(""),
    resolvedOptions: () => intl.resolvedOptions(),
  };
}
