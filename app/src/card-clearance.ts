/**
 * Where to put a selected pin so the detail card does not hide it.
 * The card is a bottom sheet on phones and a floating panel otherwise; either way
 * the pin should sit in the middle of the map area the card leaves free.
 */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MapView {
  width: number;
  height: number;
  /** Bottom edge of the search bar; the pin must stay below it. */
  topInset: number;
}

/** A pin closer than this to the card counts as covered. */
const MARGIN = 40;

/**
 * Returns the screen point (map pixels) the pin should be moved to, or null when
 * it is already clear of the card and the search bar.
 */
export function clearOfCard(
  pin: { x: number; y: number },
  view: MapView,
  card: Box | null,
): { x: number; y: number } | null {
  if (!card || card.width <= 0 || card.height <= 0) return null;
  const sheet = card.width >= view.width * 0.9;
  if (sheet) {
    if (pin.y >= view.topInset + MARGIN / 2 && pin.y < card.top - MARGIN) return null;
    const freeBottom = Math.max(card.top, view.topInset + 2 * MARGIN);
    return { x: view.width / 2, y: (view.topInset + freeBottom) / 2 };
  }
  const onRight = card.left + card.width / 2 > view.width / 2;
  if (onRight ? pin.x < card.left - MARGIN : pin.x > card.left + card.width + MARGIN) {
    if (pin.y >= view.topInset + MARGIN / 2) return null;
  }
  const freeX = onRight ? card.left / 2 : (card.left + card.width + view.width) / 2;
  return { x: freeX, y: Math.max(view.height / 2, view.topInset + 2 * MARGIN) };
}

/** MapLibre `offset` (pixels from the map centre) that puts the camera target at `target`. */
export function offsetFor(target: { x: number; y: number } | null, view: MapView): [number, number] {
  if (!target) return [0, 0];
  return [Math.round(target.x - view.width / 2), Math.round(target.y - view.height / 2)];
}
