import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shareLink } from "./share-link.ts";

const abort = () => Object.assign(new Error("cancelled"), { name: "AbortError" });

describe("sharing a spot link", () => {
  it("uses the share sheet when the device has one", async () => {
    let got: unknown;
    const r = await shareLink("https://x/1", "Spot", { share: async (d) => void (got = d), writeText: async () => assert.fail("must not copy") });
    assert.equal(r, "shared");
    assert.deepEqual(got, { title: "Spot", url: "https://x/1" });
  });
  it("copies the link when there is no share sheet", async () => {
    let copied = "";
    assert.equal(await shareLink("https://x/1", "Spot", { writeText: async (t) => void (copied = t) }), "copied");
    assert.equal(copied, "https://x/1");
  });
  it("leaves it alone when the user closes the share sheet", async () => {
    const r = await shareLink("u", "t", { share: async () => { throw abort(); }, writeText: async () => assert.fail("must not copy") });
    assert.equal(r, "cancelled");
  });
  it("falls back to copying when the share sheet breaks", async () => {
    let copied = false;
    const r = await shareLink("u", "t", { share: async () => { throw new Error("NotAllowedError"); }, writeText: async () => void (copied = true) });
    assert.equal(r, "copied");
    assert.ok(copied);
  });
  it("falls back to the old copy when the clipboard API is refused", async () => {
    const r = await shareLink("u", "t", { writeText: async () => { throw new Error("denied"); }, legacyCopy: () => true });
    assert.equal(r, "copied");
  });
  it("reports failure instead of claiming the link was copied", async () => {
    assert.equal(await shareLink("u", "t", { writeText: async () => { throw new Error("denied"); }, legacyCopy: () => false }), "failed");
    assert.equal(await shareLink("u", "t", {}), "failed");
  });
});
