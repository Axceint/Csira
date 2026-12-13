export const TICKS_PER_SECOND = 20;
export const WORLD_SIDE = 1000;

export type Tool = "watch" | "feed" | "shelter";

export type ToWorker =
  | { type: "place"; tool: "feed" | "shelter"; x: number; y: number }
  | { type: "select"; id: number | null };

export interface Details {
  id: number;
  age: number;
  generation: number;
  energy: number;
  maxEnergy: number;
  size: number;
  speed: number;
  sense: number;
  metabolism: number;
  color: number;
  hash: string;
  ancestors: string[];
}

export type FromWorker =
  | { type: "snapshot"; words: ArrayBuffer; ticks: number }
  | { type: "details"; details: Details | null }
  | { type: "status"; text: string };
