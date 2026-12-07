import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createExpression } from "@maplibre/maplibre-gl-style-spec";
import { TYPE_TO_INT } from "../../../shared/place-types.ts";
import { typeNumExpression } from "./type-expression.ts";

function evaluate(t: unknown): unknown {
  const parsed = createExpression(typeNumExpression() as never);
  assert.equal(parsed.result, "success");
  return (parsed.value as { evaluate: (g: unknown, f: unknown) => unknown }).evaluate(
    { zoom: 12 },
    { type: "Point", properties: { t }, geometry: { type: "Point", coordinates: [0, 0] } },
  );
}

describe("pin type expression", () => {
  it("reads the numeric type of live pins", () => {
    assert.equal(evaluate(4), 4);
    assert.equal(evaluate(17), 17);
  });

  it("reads the park4night code that baked tiles carry", () => {
    for (const [code, n] of Object.entries(TYPE_TO_INT)) assert.equal(evaluate(code), n, code);
  });

  it("falls back to Parking for an unknown code", () => {
    assert.equal(evaluate("NOPE"), TYPE_TO_INT.P);
  });
});
