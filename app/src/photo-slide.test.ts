import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { slideItemData } from "./photo-slide.ts";

describe("photo lightbox slide data", () => {
  it("takes the large photo and size from a button slide with no link inside", () => {
    const slide = {
      dataset: { pswpSrc: "https://cdn.example/large.jpg", pswpWidth: "1176", pswpHeight: "669" },
      querySelector: () => null,
    };
    assert.deepEqual(slideItemData({ src: "thumb.jpg" }, slide), {
      src: "https://cdn.example/large.jpg",
      width: 1176,
      height: 669,
      w: 1176,
      h: 669,
    });
  });

  it("prefers the loaded image size over the data attributes", () => {
    const slide = {
      dataset: { pswpSrc: "a.jpg", pswpWidth: "10", pswpHeight: "10" },
      querySelector: () => ({ naturalWidth: 800, naturalHeight: 600 }),
    };
    const out = slideItemData({}, slide);
    assert.equal(out.width, 800);
    assert.equal(out.height, 600);
  });

  it("leaves the size alone when it is not known yet", () => {
    const out = slideItemData({ src: "x.jpg" }, { dataset: {}, querySelector: () => null });
    assert.deepEqual(out, { src: "x.jpg" });
  });
});
