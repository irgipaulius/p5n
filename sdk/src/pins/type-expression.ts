import type maplibregl from "maplibre-gl";
import { TYPE_TO_INT } from "../colors";

/**
 * A pin's type as a number. Baked PMTiles carry the park4night code ("PN", "ASS"),
 * live and viewport pins carry the number, so read both.
 */
export function typeNumExpression(): maplibregl.ExpressionSpecification {
  const fromCode: unknown[] = ["match", ["get", "t"]];
  for (const [code, n] of Object.entries(TYPE_TO_INT)) fromCode.push(code, n);
  fromCode.push(TYPE_TO_INT.P);
  return ["to-number", ["get", "t"], fromCode] as maplibregl.ExpressionSpecification;
}
