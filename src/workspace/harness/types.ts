/** Visual suggestions, separate from robot observations and executable actions. */
export type Marker = {
  kind: "point" | "box";
  label: string;
  x: number;
  y: number;
  width?: number | null;
  height?: number | null;
};
export type HarnessVisual = {
  visualId: string;
  robotId: string;
  kind: "camera" | "route";
  createdAt: number;
  ageSeconds?: number;
  expiresAfterSeconds: number;
  previewOnly: true;
  coordinateFrame: "image_normalized" | "map";
  note: string;
  camera?: string;
  observedAt?: number;
  jpegBase64?: string;
  markers?: Marker[];
  mapSourceId?: string | null;
  revision?: number;
  goal?: [number, number];
  pose?: { x: number; y: number; yaw?: number };
  path?: [number, number][];
  robotAssociation?: "not_verified";
};
