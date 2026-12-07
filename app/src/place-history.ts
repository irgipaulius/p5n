/**
 * Browser history for the spot card.
 * Opening a card adds one entry (so Back closes it); closing a card must not add another,
 * otherwise Back would reopen the card that was just closed.
 */
interface HistoryLike {
  state: unknown;
  pushState(state: unknown, unused: string, url: string): void;
  replaceState(state: unknown, unused: string, url: string): void;
}

const CLOSED = { p5n: "closed" };

function isClosedEntry(state: unknown): boolean {
  return !!state && typeof state === "object" && (state as { p5n?: string }).p5n === "closed";
}

export function openPlaceEntry(h: HistoryLike, currentId: string | null, placeId: string): void {
  if (currentId === placeId) return;
  // An entry we left behind by closing a card is reused instead of stacking another.
  if (isClosedEntry(h.state)) h.replaceState({ placeId }, "", `/${placeId}`);
  else h.pushState({ placeId }, "", `/${placeId}`);
}

export function closePlaceEntry(h: HistoryLike, currentId: string | null): void {
  if (currentId) h.replaceState(CLOSED, "", "/");
}
