/** Signaling messages between a tab and the server. Both ends treat the other as hostile. */

export const MAX_MESSAGE_BYTES = 16_384;
/** Peers one tab holds at once. */
export const MAX_PEERS = 6;

export interface Signal {
  kind: "offer" | "answer";
  sdp: string;
}

export type ToServer = { type: "signal"; to: string; signal: Signal };

export interface IceServer {
  urls: string[];
  username: string;
  credential: string;
}

export type FromServer =
  | { type: "welcome"; id: string; epoch: number; iceServers: IceServer[] }
  /** The newcomer offers to each of these. */
  | { type: "peers"; ids: string[] }
  | { type: "signal"; from: string; signal: Signal }
  | { type: "gone"; id: string };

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

export function parseToServer(text: string): ToServer | null {
  const m = parse(text);
  if (m?.type !== "signal" || !isId(m.to)) return null;
  const signal = signalOf(m.signal);
  return signal && { type: "signal", to: m.to, signal };
}

export function parseFromServer(text: string): FromServer | null {
  const m = parse(text);
  if (!m) return null;
  if (m.type === "welcome") {
    const epochOk = Number.isInteger(m.epoch) && (m.epoch as number) >= 0 && (m.epoch as number) <= 0xffffffff;
    return isId(m.id) && epochOk && Array.isArray(m.iceServers) ? (m as unknown as FromServer) : null;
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
