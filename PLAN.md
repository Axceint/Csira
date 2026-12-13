# Csira: plan (awaiting approval)

Note: the Hungarian word is *csíra* (germ, sprout). "csira" is the unaccented form.

## Spec problems

| # | Problem | Proposal |
|---|---------|----------|
| 1 | Random genesis genomes will most likely die within minutes, so the public species goes extinct on day one. | Genesis seeds from a frozen ancestor evolved in phase 1, shipped as a static client asset. This bends "server never stores a genome": the file is a template, never a living creature. **Decision needed.** |
| 2 | Suspended or frozen tabs cannot heartbeat. A species alive only in sleeping tabs is declared extinct after 60 s. | Keep the 60 s rule. A tab that wakes into a dead epoch discards its creatures. |
| 3 | With low traffic, extinction happens within hours of launch, and it is permanent: the site is then a fossil page forever. | Assume intended. Production has exactly one epoch; only the dev reset makes another. |
| 4 | A server restart or outage would count as "no hosts". | The 60 s timer counts server uptime only. Epoch state is persisted. |
| 5 | Population, births and liveness are self-reported. One fake host keeps the species "alive" forever and can pollute the fossil log. | Clamp and rate-limit reports. Cannot be prevented; documented in `docs/LIMITS.md`. |
| 6 | Relay-only protects honest peers, but the TURN server and signaling see every IP, and ICE candidates can carry addresses in `raddr`. | Server forwards relay candidates only and strips `raddr`. Privacy note on the site. |
| 7 | TURN needs a public host with a public IP. Phase 3 cannot be finished for free on a laptop, and an open relay gets abused. | Small VPS or a hosted TURN free tier; asked before spending. Short-lived HMAC credentials, quotas, private address ranges denied. |
| 8 | "Size" has a cost and no benefit, so it evolves to the minimum. | `eat` also takes much smaller creatures. |
| 9 | "Generation" is undefined with overlapping lifetimes. | 10,000 generations = median lineage depth of the living population. |
| 10 | "Visibly differs from random" is not testable. | Food intake per tick at least 2x that of random genomes in the same arena, plus side-by-side trajectory plots. |
| 11 | A 10-minute visit sees about 10 generations; visitors will not watch evolution happen. | Accept. The fossil tree carries the long history. |
| 12 | Logging every birth is large and spammable. | Log only creatures that reproduced, batched, rate-capped. |

## Design

- **World**: 2D torus per tab, fixed energy influx per tick, 30 Hz simulation, 60 fps rendering with interpolation. Population cap 500.
- **Energy ledger**: change = influx + visitor feed + immigrants - emigrants - dissipation. Tested exactly this way.
- **Brain**: 10 inputs, 8 recurrent hidden units, 5 outputs, about 200 `f32` weights. Under 1 KB per genome.
- **Traits**: size, speed, sense range, metabolism, color (neutral).
- **Climate**: the host's local hour sets food rate and movement cost. Headless runs sweep it.
- **Shelter**: a decaying disc that lowers metabolic cost.
- **Ancestry**: each creature carries its last 16 ancestor hashes.
- **Migration**: sender deletes before sending, no retry, receiver drops duplicate ids.

## Layout

```
Cargo.toml              workspace
crates/core/            simulation, genome, PRNG, codec, validation; no dependencies
crates/headless/        CLI: seed + ticks -> CSV
crates/wasm/            plain C ABI exports; no wasm-bindgen
web/                    Vite + TypeScript: worker, webgl, net, ui
server/                 Node 22: signaling, matching, heartbeats, epochs, fossil log
server/dev.ts           dev entry with reset; not imported or shipped by production
shared/protocol.ts      message types and validators for web and server
deploy/                 coturn config, container files
scripts/plot.mjs        CSV -> SVG
scripts/churn.mjs       100 hosts joining and leaving
docs/LIMITS.md          what a modified client can do
```

## Dependencies

- Rust: none.
- Web: `vite`, `typescript`.
- Server: `ws`. SQLite via built-in `node:sqlite`.
- Toolchain to install: rustup with `x86_64-pc-windows-gnu` (no MSVC tools on this machine) and `wasm32-unknown-unknown`.

## Phases

Each ends with a running demo and waits for approval.

1. **Headless.** Core + CLI + plots. Done: 8 of 10 seeds reach 10,000 generations and pass item 10. Otherwise tune and report.
2. **One tab.** Worker, WebGL, inspection, feed and shelter. Done: 500 creatures at 60 fps.
3. **Migration.** Signaling, coturn, validation. Done: two machines on different networks exchange creatures.
4. **Extinction.** Epochs, fossil log, tree of life, dev reset.
5. **Polish.** Visuals, mobile, reduced motion, text description, deployment (asked first).

Tests (energy conservation, mutation bounds, message validation, extinction timing) land with the phase that adds the code; the churn script lands in phase 4.
