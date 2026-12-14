import type { Beat } from "../../shared/protocol";

export const TICKS_PER_SECOND = 20;
export const WORLD_SIDE = 1000;

export type Tool = "watch" | "feed" | "shelter";

export type ToWorker =
  | { type: "place"; tool: "feed" | "shelter"; x: number; y: number }
  | { type: "select"; id: number | null }
  | { type: "link"; epoch: number; linked: boolean }
  | { type: "immigrant"; packet: ArrayBuffer }
  /** Create the patch: with founders if this tab seeds the epoch, else empty. */
  | { type: "begin"; found: boolean };

export interface Crossing {
  x: number;
  y: number;
  generation: number;
  hosts: number;
}

export interface Details {
  id: number;
  /** Ids of living relatives in this tab. */
  kin: number[];
  age: number;
  generation: number;
  energy: number;
  maxEnergy: number;
  size: number;
  speed: number;
  sense: number;
  metabolism: number;
  color: number;
  hosts: number;
  hash: string;
  ancestors: string[];
}

export type FromWorker =
  | { type: "snapshot"; words: ArrayBuffer; ticks: number }
  | { type: "details"; details: Details | null }
  | { type: "status"; text: string }
  | { type: "emigrant"; crossing: Crossing; packet: ArrayBuffer }
  | { type: "arrived"; crossing: Crossing }
  | { type: "census"; report: Omit<Beat, "epoch"> };
