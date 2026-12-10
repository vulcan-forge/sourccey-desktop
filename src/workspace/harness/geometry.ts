type Point = [number, number];

/** One pixels-per-metre scale preserves map distances and angles on both axes. */
export function routeGeometry(points: Point[]) {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const lowX = Math.min(...xs), highX = Math.max(...xs);
  const lowY = Math.min(...ys), highY = Math.max(...ys);
  const scale = Math.min(340 / (highX - lowX + .5), 230 / (highY - lowY + .5));
  const centerX = (lowX + highX) / 2, centerY = (lowY + highY) / 2;
  const project = ([x, y]: Point): Point => [200 + (x - centerX) * scale, 135 - (y - centerY) * scale];
  const ideal = 90 / scale;
  const magnitude = 10 ** Math.floor(Math.log10(ideal));
  const step = ideal / magnitude;
  const metres = (step >= 5 ? 5 : step >= 2 ? 2 : 1) * magnitude;
  return { project, scale, scaleBar: { metres, pixels: metres * scale } };
}
