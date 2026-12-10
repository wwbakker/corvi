import { expect, test } from "bun:test";
import { trafficLightPosition, TRAFFIC_LIGHTS } from "@corvi/web/chrome";
import { validZoom } from "../src/electron/zoom.ts";

test("the window takes only a zoom that leaves the page usable", () => {
  expect(validZoom(0.8)).toBe(0.8);
  expect(validZoom(2)).toBe(2);
  for (const refused of [0, -1, 0.1, 10, NaN, Infinity, "1", null, undefined])
    expect(validZoom(refused)).toBeUndefined();
});

test("the traffic lights stay in the middle of the zoomed title row", () => {
  expect(trafficLightPosition(1)).toEqual(TRAFFIC_LIGHTS.position);
  expect(trafficLightPosition(2)).toEqual({ x: TRAFFIC_LIGHTS.position.x, y: 42 });
});
