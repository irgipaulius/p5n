import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAP_THEMES,
  MAP_THEME_KEY,
  chromeFor,
  defaultTheme,
  isMapTheme,
  loadMapTheme,
  saveMapTheme,
  savedMapTheme,
} from "./themes.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
}

const blocked = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("default map theme", () => {
  it("is dark on a dark-mode device and light otherwise", () => {
    assert.equal(defaultTheme(true), "dark");
    assert.equal(defaultTheme(false), "light");
    assert.equal(loadMapTheme(memoryStorage(), true), "dark");
    assert.equal(loadMapTheme(memoryStorage(), false), "light");
  });

  it("never defaults to topo", () => {
    assert.notEqual(defaultTheme(true), "topo");
    assert.notEqual(defaultTheme(false), "topo");
  });
});

describe("saved map theme", () => {
  it("wins over the device colour scheme", () => {
    for (const theme of MAP_THEMES) {
      const storage = memoryStorage({ [MAP_THEME_KEY]: theme });
      assert.equal(loadMapTheme(storage, true), theme);
      assert.equal(loadMapTheme(storage, false), theme);
    }
  });

  it("is ignored when it is not one of the known maps", () => {
    const storage = memoryStorage({ [MAP_THEME_KEY]: "neon" });
    assert.equal(savedMapTheme(storage), null);
    assert.equal(loadMapTheme(storage, true), "dark");
    assert.equal(loadMapTheme(storage, false), "light");
  });

  it("round-trips through storage", () => {
    const storage = memoryStorage();
    assert.equal(savedMapTheme(storage), null);
    saveMapTheme("topo", storage);
    assert.equal(storage.data.get(MAP_THEME_KEY), "topo");
    assert.equal(savedMapTheme(storage), "topo");
    assert.equal(loadMapTheme(storage, true), "topo");
  });

  it("survives blocked or missing storage", () => {
    assert.equal(loadMapTheme(blocked, true), "dark");
    assert.equal(loadMapTheme(null, false), "light");
    assert.doesNotThrow(() => saveMapTheme("light", blocked));
    assert.doesNotThrow(() => saveMapTheme("light", null));
  });
});

describe("theme helpers", () => {
  it("recognises exactly the three maps", () => {
    assert.deepEqual([...MAP_THEMES], ["dark", "light", "topo"]);
    assert.ok(isMapTheme("topo"));
    assert.ok(!isMapTheme("Topo"));
    assert.ok(!isMapTheme(null));
  });

  it("uses dark page chrome only on the dark map", () => {
    assert.equal(chromeFor("dark"), "dark");
    assert.equal(chromeFor("light"), "light");
    assert.equal(chromeFor("topo"), "light");
  });
});
