import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clearOfCard, offsetFor } from "./card-clearance.ts";

const phone = { width: 412, height: 915, topInset: 64 };
const desk = { width: 1280, height: 800, topInset: 64 };
// Bottom sheet 55% of a 915 px phone.
const sheet = { left: 0, top: 410, width: 412, height: 505 };
// Floating desktop card, right 16 / bottom 16, 420 wide.
const float = { left: 844, top: 150, width: 420, height: 634 };

describe("selected pin vs detail card", () => {
  it("moves a pin at the phone's map centre (hidden under the sheet) into the free area above it", () => {
    const t = clearOfCard({ x: 206, y: 457 }, phone, sheet);
    assert.ok(t);
    assert.equal(t.x, 206);
    assert.ok(t.y > phone.topInset && t.y < sheet.top - 40, `y ${t.y}`);
    const [dx, dy] = offsetFor(t, phone);
    assert.equal(dx, 0);
    assert.ok(dy < 0);
  });

  it("leaves a pin that is already clear of the sheet alone", () => {
    assert.equal(clearOfCard({ x: 200, y: 200 }, phone, sheet), null);
  });

  it("still finds room above a very tall sheet", () => {
    const tall = { left: 0, top: 138, width: 412, height: 777 };
    const t = clearOfCard({ x: 206, y: 457 }, phone, tall);
    assert.ok(t);
    assert.ok(t.y >= phone.topInset + 40, `y ${t.y}`);
  });

  it("does not move the camera on desktop when the card is off to the right", () => {
    assert.equal(clearOfCard({ x: 640, y: 400 }, desk, float), null);
  });

  it("moves a pin to the left of a floating card that would cover it", () => {
    const t = clearOfCard({ x: 900, y: 400 }, desk, float);
    assert.ok(t);
    assert.ok(t.x < float.left - 100);
  });

  it("does nothing without a card", () => {
    assert.equal(clearOfCard({ x: 1, y: 1 }, phone, null), null);
    assert.deepEqual(offsetFor(null, phone), [0, 0]);
  });
});
