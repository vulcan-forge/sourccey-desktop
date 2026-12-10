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
  /** Client-only monotonic receipt anchor; never used as source evidence. */
  receivedAtMonotonic?: number;
  unavailable?: "expired" | "removed";
  evidenceAgeSeconds?: number | null;
  evidenceAgeBasis?: "receipt" | "acquisition";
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
  robotAssociation?: "verified" | "not_verified";
  associationEvidence?: MapAssociation;
};

export type MapAssociation = {
  status: "verified" | "not_verified";
  reason: string;
  method?: "adapter_address";
  sourceId?: string;
  serviceEpoch?: string;
};
