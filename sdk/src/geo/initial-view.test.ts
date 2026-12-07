import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { resolveInitialView } from "./initial-view.ts";

type Handler = (e: { originalEvent?: unknown }) => void;

function fakeMap() {
  const handlers = new Map<string, Set<Handler>>();
  const calls: Array<[string, unknown]> = [];
  return {
    calls,
    jumpTo: (o: unknown) => calls.push(["jumpTo", o]),
    flyTo: (o: unknown) => calls.push(["flyTo", o]),
    on: (name: string, h: Handler) => void (handlers.get(name) ?? handlers.set(name, new Set()).get(name)!).add(h),
    off: (name: string, h: Handler) => void handlers.get(name)?.delete(h),
    emit: (name: string, e: { originalEvent?: unknown } = {}) => handlers.get(name)?.forEach((h) => h(e)),
  };
}

let answerGps: ((pos: { coords: { latitude: number; longitude: number } }) => void) | null = null;
const realFetch = globalThis.fetch;
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

beforeEach(() => {
  answerGps = null;
  globalThis.fetch = (async () => new Response(JSON.stringify({ lat: 40, lng: -3, source: "ip" }))) as typeof fetch;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { geolocation: { getCurrentPosition: (ok: typeof answerGps) => void (answerGps = ok) } },
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realNavigator) Object.defineProperty(globalThis, "navigator", realNavigator);
});

describe("initial map view", () => {
  it("does not wait for the location prompt to be answered", async () => {
    const map = fakeMap();
    const view = await Promise.race([
      resolveInitialView(map as never, ""),
      new Promise<"stuck">((r) => setTimeout(() => r("stuck"), 500)),
    ]);
    assert.notEqual(view, "stuck", "init hangs until the person answers the location prompt");
    assert.equal((view as { source: string }).source, "ip");
  });

  it("flies to the location fix when it arrives", async () => {
    const map = fakeMap();
    await resolveInitialView(map as never, "");
    answerGps!({ coords: { latitude: 37.3, longitude: -5.8 } });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(map.calls.at(-1), ["flyTo", { center: [-5.8, 37.3], zoom: 11, duration: 600 }]);
  });

  it("leaves the map alone when the person moved it before the fix arrived", async () => {
    const map = fakeMap();
    await resolveInitialView(map as never, "");
    map.emit("movestart", { originalEvent: {} });
    answerGps!({ coords: { latitude: 37.3, longitude: -5.8 } });
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(!map.calls.some(([name]) => name === "flyTo"));
  });
});
