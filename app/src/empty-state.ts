/** What to tell the user when their filters leave the map with nothing to show. */
export interface EmptyInputs {
  /** Spot filters are active (text, attributes, rating, photos or a type unchecked). */
  spotsFiltered: boolean;
  /** Spots matching in view, or null while unknown or searching. */
  spotsShown: number | null;
  evOn: boolean;
  /** Chargers loaded in view before filters / after filters. */
  evTotal: number;
  evShown: number;
}

export type EmptyState =
  | { kind: "spots"; message: string; action: string }
  | { kind: "ev"; message: string; action: string }
  | null;

export function emptyState(i: EmptyInputs): EmptyState {
  if (i.spotsFiltered && i.spotsShown === 0) {
    return { kind: "spots", message: "No spots match your filters here.", action: "Clear filters" };
  }
  if (i.evOn && i.evTotal > 0 && i.evShown === 0) {
    return { kind: "ev", message: "No chargers match your filters here.", action: "Show all chargers" };
  }
  return null;
}
