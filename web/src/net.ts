import {
  MAX_PEERS,
  parseFromServer,
  type Beat,
  type IceServer,
  type Signal,
  type SpeciesState,
  type ToServer,
} from "../../shared/protocol";

/** Migrant packets accepted from one peer in a minute. */
const PER_PEER_PER_MINUTE = 20;
const PACKET_BYTES = 1072;
const GATHER_TIMEOUT_MS = 5000;

interface Peer {
  connection: RTCPeerConnection;
  channel: RTCDataChannel | null;
  allowance: number;
  since: number;
}

export interface Link {
  epoch: number;
  peers: number;
}

export interface Events {
  link(link: Link): void;
  packet(packet: ArrayBuffer): void;
  welcome(epoch: number, state: SpeciesState): void;
  found(): void;
  species(population: number, hosts: number, age: number): void;
  extinct(): void;
}

export function connect(events: Events) {
  const peers = new Map<string, Peer>();
  let socket: WebSocket;
  let iceServers: IceServer[] = [];
  let epoch = 0;
  let retry = 1000;
  let closed = false;

  const open = () => [...peers.values()].filter((p) => p.channel?.readyState === "open");
  const report = () => events.link({ epoch, peers: open().length });

  function drop(id: string) {
    peers.get(id)?.connection.close();
    peers.delete(id);
    report();
  }

  function adopt(peer: Peer, channel: RTCDataChannel) {
    peer.channel = channel;
    channel.binaryType = "arraybuffer";
    channel.onopen = report;
    channel.onclose = report;
    channel.onmessage = ({ data }) => {
      if (!(data instanceof ArrayBuffer) || data.byteLength !== PACKET_BYTES) return;
      const now = performance.now();
      peer.allowance = Math.min(PER_PEER_PER_MINUTE, peer.allowance + ((now - peer.since) / 60_000) * PER_PEER_PER_MINUTE);
      peer.since = now;
      if (peer.allowance < 1) return;
      peer.allowance -= 1;
      events.packet(data);
    };
  }

  function create(id: string): Peer {
    // Relay only: the other side never learns this machine's addresses.
    const connection = new RTCPeerConnection({ iceServers, iceTransportPolicy: "relay" });
    const peer: Peer = { connection, channel: null, allowance: PER_PEER_PER_MINUTE, since: performance.now() };
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === "failed" || connection.connectionState === "closed") drop(id);
    };
    connection.ondatachannel = ({ channel }) => adopt(peer, channel);
    peers.set(id, peer);
    return peer;
  }

  /** Waits for candidates so that one message carries the whole description. */
  async function describe(connection: RTCPeerConnection, kind: Signal["kind"]): Promise<Signal> {
    await connection.setLocalDescription();
    if (connection.iceGatheringState !== "complete") {
      await new Promise<void>((done) => {
        setTimeout(done, GATHER_TIMEOUT_MS);
        connection.addEventListener("icegatheringstatechange", () => {
          if (connection.iceGatheringState === "complete") done();
        });
      });
    }
    return { kind, sdp: connection.localDescription!.sdp };
  }

  const signal = (to: string, value: Signal) => socket.send(JSON.stringify({ type: "signal", to, signal: value } satisfies ToServer));

  async function handle(text: string) {
    const message = parseFromServer(text);
    if (!message) return;
    if (message.type === "welcome") {
      ({ epoch, iceServers } = message);
      events.welcome(epoch, message.state);
      report();
    } else if (message.type === "found") {
      events.found();
    } else if (message.type === "species") {
      events.species(message.population, message.hosts, message.age);
    } else if (message.type === "extinct") {
      events.extinct();
    } else if (message.type === "peers") {
      for (const id of message.ids) {
        const peer = create(id);
        adopt(peer, peer.connection.createDataChannel("migrants"));
        signal(id, await describe(peer.connection, "offer"));
      }
    } else if (message.type === "gone") {
      drop(message.id);
    } else {
      const { from } = message;
      const { kind, sdp } = message.signal;
      if (kind === "offer") {
        if (peers.has(from) || peers.size >= MAX_PEERS) return;
        const peer = create(from);
        await peer.connection.setRemoteDescription({ type: "offer", sdp });
        signal(from, await describe(peer.connection, "answer"));
      } else {
        await peers.get(from)?.connection.setRemoteDescription({ type: "answer", sdp });
      }
    }
  }

  function dial() {
    socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/signal`);
    socket.onopen = () => (retry = 1000);
    // A bad description from a peer must not take the whole link down.
    socket.onmessage = ({ data }) => handle(String(data)).catch((error) => console.warn("signaling", error));
    socket.onclose = () => {
      if (closed) return;
      // Existing peer channels keep working; new ones wait for the server.
      setTimeout(dial, retry);
      retry = Math.min(retry * 2, 30_000);
    };
  }
  dial();

  return {
    beat(report: Omit<Beat, "epoch">) {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({ type: "beat", epoch, ...report } satisfies ToServer));
    },
    /** Drops the server and every peer. */
    close() {
      closed = true;
      socket.close();
      peers.forEach((p) => p.connection.close());
      peers.clear();
    },
    /** At most once: the packet goes to one peer, or is lost. */
    send(packet: ArrayBuffer) {
      const ready = open();
      ready[Math.floor(Math.random() * ready.length)]?.channel!.send(packet);
    },
  };
}
