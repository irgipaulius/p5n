import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { placeLoadError } from "./place-error.ts";

describe("spot card load errors", () => {
  it("say a missing spot is missing, not 'Error: HTTP 404'", () => {
    const e = placeLoadError(new Error("HTTP 404"));
    assert.equal(e.title, "Spot not found");
    assert.doesNotMatch(e.text, /HTTP|Error/);
  });
  it("say it is a connection problem for network failures", () => {
    const e = placeLoadError(new TypeError("Failed to fetch"));
    assert.equal(e.title, "Can't load this spot");
    assert.doesNotMatch(e.text, /fetch|TypeError/);
  });
  it("treat server errors like connection problems", () => {
    assert.equal(placeLoadError(new Error("HTTP 502")).title, "Can't load this spot");
  });
});
