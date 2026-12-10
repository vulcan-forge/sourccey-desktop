import { describe, expect, test } from "bun:test";
import { routeGeometry } from "../../src/workspace/harness/geometry";
import { receiveVisual, visualTiming } from "../../src/workspace/harness/timing";
import type { HarnessVisual } from "../../src/workspace/harness/types";

describe("route map proportions", () => {
  test("unequal bounds preserve equal metre lengths and diagonal angles", () => {
    const { project, scale, scaleBar } = routeGeometry([[0, 0], [20, 1]]);
    const origin = project([0, 0]), x = project([1, 0]), y = project([0, 1]);
    expect(x[0] - origin[0]).toBeCloseTo(origin[1] - y[1], 8);
    expect(scaleBar.pixels / scaleBar.metres).toBeCloseTo(scale, 8);
    for (const p of [[0, 0], [20, 1]] as [number, number][]) {
      const [px, py] = project(p);
      expect(px).toBeGreaterThanOrEqual(30);
      expect(px).toBeLessThanOrEqual(370);
      expect(py).toBeGreaterThanOrEqual(20);
      expect(py).toBeLessThanOrEqual(250);
    }
  });
  test("horizontal, vertical and single-point routes have finite geometry", () => {
    for (const points of [[[0, 0]], [[0, 0], [0, 12]], [[-8, 2], [4, 2]]] as [number, number][][]) {
      const geometry = routeGeometry(points);
      expect(Number.isFinite(geometry.scale)).toBe(true);
      expect(geometry.scaleBar.metres).toBeGreaterThan(0);
    }
  });
});

describe("retained preview timing", () => {
  const visual: HarnessVisual = { kind: "camera", visualId: "v", robotId: "r", createdAt: 1,
    ageSeconds: 119, expiresAfterSeconds: 120, evidenceAgeSeconds: .5, evidenceAgeBasis: "receipt",
    previewOnly: true, coordinateFrame: "image_normalized", note: "Snapshot" };
  test("expires monotonically without polling or wall-clock timestamps", () => {
    const received = receiveVisual(visual, 1000);
    expect(visualTiming(received, 1500)).toMatchObject({ age: 119.5, remaining: .5, evidenceAge: 120, expired: false });
    expect(visualTiming(received, 2000).expired).toBe(true);
  });
  test("metadata refresh preserves original age, while unavailable previews stay expired", () => {
    const refreshed = receiveVisual({ ...visual, ageSeconds: 119.9 }, 2000);
    expect(visualTiming(refreshed, 2200).expired).toBe(true);
    expect(visualTiming(receiveVisual({ ...visual, ageSeconds: 0, unavailable: "removed" }, 0), 1).expired).toBe(true);
    expect(visualTiming(receiveVisual({ ...visual, evidenceAgeSeconds: null }, 0), 1).evidenceAge).toBeNull();
  });
});
