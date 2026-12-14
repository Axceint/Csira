//! Plain C ABI around one `World`. Data crosses the boundary through `OUT` as 32-bit words.

use csira_core::genome::{Genome, BYTES, SENSE, SIZE, SPEED};
use csira_core::rng::Rng;
use csira_core::migrant::PACKET_BYTES;
use csira_core::world::{Config, Crossing, World};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    world: Option<World>,
    genome: Vec<u8>,
    packet: Vec<u8>,
    out: Vec<u32>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn with<R>(f: impl FnOnce(&mut State) -> R) -> R {
    STATE.with(|s| f(&mut s.borrow_mut()))
}

fn browser_config() -> Config {
    Config {
        influx: 120.0,
        ..Config::default()
    }
}

/// Buffer the host fills with an encoded ancestor genome before `genesis`.
#[no_mangle]
pub extern "C" fn genome_buffer() -> *mut u8 {
    with(|s| {
        s.genome = vec![0; BYTES];
        s.genome.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn genesis(seed: u32) -> bool {
    with(|s| {
        let ancestor = Genome::from_bytes(&s.genome);
        s.world = ancestor.map(|a| World::genesis(browser_config(), &a, seed as u64));
        s.world.is_some()
    })
}

/// An unseeded patch that waits for migrants.
#[no_mangle]
pub extern "C" fn empty(seed: u32) {
    with(|s| {
        let world = World::with_genomes(browser_config(), Vec::new(), Rng::new(seed as u64));
        s.world = Some(world);
    })
}

/// Writes `[population, max_generation, mean size, mean speed, mean sense, fossils]`
/// and then (hash, parent) word pairs for up to `max_fossils` unreported births.
#[no_mangle]
pub extern "C" fn census(max_fossils: u32) -> *const u32 {
    with(|s| {
        let State { world, out, .. } = s;
        out.clear();
        let Some(w) = world else {
            out.extend([0; 6]);
            return out.as_ptr();
        };
        let n = w.creatures.len();
        let mean = |t: usize| {
            let sum: f32 = w.creatures.iter().map(|c| c.genome.traits[t]).sum();
            (sum / n.max(1) as f32).to_bits()
        };
        let generation = w.creatures.iter().map(|c| c.generation).max().unwrap_or(0);
        let take = w.fossils.len().min(max_fossils as usize);
        out.extend([n as u32, generation, mean(SIZE), mean(SPEED), mean(SENSE), take as u32]);
        for (hash, parent) in w.fossils.drain(..take) {
            for h in [hash, parent] {
                out.extend([(h >> 32) as u32, h as u32]);
            }
        }
        out.as_ptr()
    })
}

/// Advances one tick. `time_of_day` is the host's local time as a fraction in [0, 1).
#[no_mangle]
pub extern "C" fn step(time_of_day: f32) {
    with(|s| {
        if let Some(w) = &mut s.world {
            w.clock = time_of_day.is_finite().then(|| time_of_day.rem_euclid(1.0));
            w.step();
        }
    })
}

#[no_mangle]
pub extern "C" fn feed(x: f32, y: f32) -> bool {
    with(|s| s.world.as_mut().is_some_and(|w| w.feed(x, y)))
}

#[no_mangle]
pub extern "C" fn build_shelter(x: f32, y: f32) -> bool {
    with(|s| s.world.as_mut().is_some_and(|w| w.build_shelter(x, y)))
}

/// Sets the species epoch and whether any peer can take emigrants.
#[no_mangle]
pub extern "C" fn set_link(epoch: u32, linked: bool) {
    with(|s| {
        if let Some(w) = &mut s.world {
            w.epoch = epoch;
            w.linked = linked;
        }
    })
}

fn crossing_words(c: Crossing) -> [u32; 4] {
    [c.x.to_bits(), c.y.to_bits(), c.generation, c.hosts]
}

/// Writes `[x, y, generation, hosts]` and then the packet of the creature that left
/// this tick. Returns null when none did.
#[no_mangle]
pub extern "C" fn emigrant() -> *const u32 {
    with(|s| {
        let State { world, out, .. } = s;
        let Some((crossing, packet)) = world.as_mut().and_then(World::take_emigrant) else {
            return std::ptr::null();
        };
        out.clear();
        out.extend(crossing_words(crossing));
        out.extend(
            packet
                .chunks_exact(4)
                .map(|b| u32::from_le_bytes(b.try_into().unwrap())),
        );
        out.as_ptr()
    })
}

/// Buffer of `PACKET_BYTES` the host fills before `immigrate`.
#[no_mangle]
pub extern "C" fn packet_buffer() -> *mut u8 {
    with(|s| {
        s.packet = vec![0; PACKET_BYTES];
        s.packet.as_mut_ptr()
    })
}

/// Admits the buffered packet and writes `[x, y, generation, hosts]`, or returns null.
#[no_mangle]
pub extern "C" fn immigrate() -> *const u32 {
    with(|s| {
        let State {
            world, packet, out, ..
        } = s;
        let Some(crossing) = world.as_mut().and_then(|w| w.immigrate(packet)) else {
            return std::ptr::null();
        };
        out.clear();
        out.extend(crossing_words(crossing));
        out.as_ptr()
    })
}

/// Writes `[creatures, food, shelters, max_generation]`, then 7 words per creature
/// (id, x, y, heading, size, color, energy fraction), 2 per food, 3 per shelter.
#[no_mangle]
pub extern "C" fn snapshot() -> *const u32 {
    with(|s| {
        let State { world, out, .. } = s;
        out.clear();
        let Some(w) = world else {
            out.extend([0; 4]);
            return out.as_ptr();
        };
        let max_generation = w.creatures.iter().map(|c| c.generation).max().unwrap_or(0);
        out.extend([
            w.creatures.len() as u32,
            w.food.len() as u32,
            w.shelters.len() as u32,
            max_generation,
        ]);
        for c in &w.creatures {
            let t = &c.genome.traits;
            out.push(c.id as u32);
            out.extend(
                [
                    c.x,
                    c.y,
                    c.heading,
                    t[0],
                    t[4],
                    (c.energy / c.max_energy()) as f32,
                ]
                .map(f32::to_bits),
            );
        }
        for f in &w.food {
            out.extend([f.x, f.y].map(f32::to_bits));
        }
        for h in &w.shelters {
            let left = h.ticks_left as f32 / csira_core::world::SHELTER_TICKS as f32;
            out.extend([h.x, h.y, left].map(f32::to_bits));
        }
        out.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn out_len() -> usize {
    with(|s| s.out.len())
}

/// Writes `[age, generation, energy, max_energy, size, speed, sense, metabolism, color, hosts]`,
/// then the genome hash and 16 ancestor hashes as (high, low) word pairs, then a
/// count of living relatives and their ids.
/// Returns null when no living creature has this id.
#[no_mangle]
pub extern "C" fn inspect(id: u32) -> *const u32 {
    with(|s| {
        let State { world, out, .. } = s;
        let Some((w, c)) = world
            .as_ref()
            .and_then(|w| Some((w, w.creatures.iter().find(|c| c.id as u32 == id)?)))
        else {
            return std::ptr::null();
        };
        out.clear();
        out.extend([c.age, c.generation]);
        out.extend([c.energy as f32, c.max_energy() as f32].map(f32::to_bits));
        out.extend(c.genome.traits.map(f32::to_bits));
        out.push(c.hosts);
        for h in std::iter::once(&c.hash).chain(&c.ancestors) {
            out.extend([(h >> 32) as u32, *h as u32]);
        }
        let kin = w.kin(c.id);
        out.push(kin.len() as u32);
        out.extend(kin.into_iter().map(|id| id as u32));
        out.as_ptr()
    })
}
