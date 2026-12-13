/** Signaling messages between a tab and the server. Both ends treat the other as hostile. */

export const MAX_MESSAGE_BYTES = 16_384;
/** Peers one tab holds at once. */
export const MAX_PEERS = 6;

export interface Signal {
  kind: "offer" | "answer";
  sdp: string;
}

export type SpeciesState = "unborn" | "alive" | "extinct";

/** Births one heartbeat may report. */
export const MAX_FOSSILS_PER_BEAT = 100;

/** What a host tells the server about its patch: statistics and hashes only. */
export interface Beat {
  epoch: number;
  population: number;
  generation: number;
  size: number;
  speed: number;
  sense: number;
  /** [genome hash, parent hash] of creatures that have reproduced. */
  fossils: [string, string][];
}

export type ToServer = { type: "signal"; to: string; signal: Signal } | ({ type: "beat" } & Beat);

export interface IceServer {
  urls: string[];
  username: string;
  credential: string;
}

export type FromServer =
  | { type: "welcome"; id: string; epoch: number; state: SpeciesState; iceServers: IceServer[] }
  /** You must seed this epoch with its founders. */
  | { type: "found" }
  | { type: "species"; population: number; hosts: number; age: number }
  | { type: "extinct" }
  /** The newcomer offers to each of these. */
  | { type: "peers"; ids: string[] }
  | { type: "signal"; from: string; signal: Signal }
  | { type: "gone"; id: string };

export interface TreeNode {
  id: string;
  parent: string | null;
  /** Births between this node and its parent node. */
  steps: number;
  /** Seconds after the species began. */
  at: number;
}

export interface FossilRecord {
  epoch: number;
  state: SpeciesState;
  /** Seconds from genesis to now, or to extinction. */
  age: number;
  population: number;
  hosts: number;
  peakPopulation: number;
  deepestGeneration: number;
  samples: { at: number; population: number; hosts: number; size: number; speed: number; sense: number }[];
  tree: TreeNode[];
}

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{16}$/.test(v);

function parse(text: string): Fields | null {
  if (text.length > MAX_MESSAGE_BYTES) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function signalOf(v: unknown): Signal | null {
  if (!isObject(v) || (v.kind !== "offer" && v.kind !== "answer") || typeof v.sdp !== "string") return null;
  return { kind: v.kind, sdp: v.sdp };
}

const within = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && v >= lo && v <= hi;
const count = (v: unknown, max: number): v is number => Number.isInteger(v) && within(v, 0, max);

function beatOf(m: Fields): ToServer | null {
  const { epoch, population, generation, size, speed, sense, fossils } = m;
  if (!count(epoch, 0xffffffff) || !count(population, 500) || !count(generation, 10_000_000)) return null;
  if (!within(size, 0, 2) || !within(speed, 0, 4) || !within(sense, 0, 120)) return null;
  if (!Array.isArray(fossils) || fossils.length > MAX_FOSSILS_PER_BEAT) return null;
  if (!fossils.every((f) => Array.isArray(f) && f.length === 2 && isId(f[0]) && isId(f[1]) && f[0] !== f[1])) return null;
  return { type: "beat", epoch, population, generation, size, speed, sense, fossils };
}

export function parseToServer(text: string): ToServer | null {
  const m = parse(text);
  if (m?.type === "beat") return beatOf(m);
  if (m?.type !== "signal" || !isId(m.to)) return null;
  const signal = signalOf(m.signal);
  return signal && { type: "signal", to: m.to, signal };
}

export function parseFromServer(text: string): FromServer | null {
  const m = parse(text);
  if (!m) return null;
  if (m.type === "welcome") {
    const epochOk = Number.isInteger(m.epoch) && (m.epoch as number) >= 0 && (m.epoch as number) <= 0xffffffff;
    const stateOk = m.state === "unborn" || m.state === "alive" || m.state === "extinct";
    return isId(m.id) && epochOk && stateOk && Array.isArray(m.iceServers) ? (m as unknown as FromServer) : null;
  }
  if (m.type === "found" || m.type === "extinct") return { type: m.type };
  if (m.type === "species") {
    return count(m.population, 1e9) && count(m.hosts, 1e6) && count(m.age, 1e12)
      ? { type: "species", population: m.population, hosts: m.hosts, age: m.age }
      : null;
  }
  if (m.type === "peers") {
    return Array.isArray(m.ids) && m.ids.length <= MAX_PEERS && m.ids.every(isId) ? { type: "peers", ids: m.ids } : null;
  }
  if (m.type === "gone") return isId(m.id) ? { type: "gone", id: m.id } : null;
  if (m.type === "signal" && isId(m.from)) {
    const signal = signalOf(m.signal);
    return signal && { type: "signal", from: m.from, signal };
  }
  return null;
}

/**
 * Keeps only relay candidates and blanks their related address, so a peer never
 * learns where the other one is.
 */
export function relayOnly(sdp: string): string {
  return sdp
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("a=candidate:") || / typ relay( |$)/.test(line))
    .map((line) =>
      line.startsWith("a=candidate:")
        ? line.replace(/ raddr \S+/, " raddr 0.0.0.0").replace(/ rport \d+/, " rport 0")
        : line,
    )
    .join("\r\n");
}
