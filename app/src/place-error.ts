/** What to tell someone when a spot card cannot load. */
export function placeLoadError(err: unknown): { title: string; text: string } {
  const message = err instanceof Error ? err.message : String(err);
  if (/\bHTTP 404\b/.test(message)) {
    return { title: "Spot not found", text: "This spot isn't on the map. It may have been removed." };
  }
  return { title: "Can't load this spot", text: "Check your connection and try again." };
}
