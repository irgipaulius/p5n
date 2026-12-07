/** How often the scraper panel refreshes while someone can see it. */
export const SCRAPE_POLL_MS = 10_000;

/** The scraper panel is only worth a request when the tab is visible and the panel is on screen. */
export function shouldPollScrape(state: { tabHidden: boolean; phone: boolean; panelOpen: boolean }): boolean {
  if (state.tabHidden) return false;
  return !state.phone || state.panelOpen;
}
