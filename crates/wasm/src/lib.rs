//! Plain C ABI around one `World`. Data crosses the boundary through `OUT` as 32-bit words.

use csira_core::genome::{Genome, BYTES};
use csira_core::world::{Config, World};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    world: Option<World>,
    genome: Vec<u8>,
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

/// Writes `[age, generation, energy, max_energy, size, speed, sense, metabolism, color]`,
/// then the genome hash and 16 ancestor hashes as (high, low) word pairs.
/// Returns null when no living creature has this id.
#[no_mangle]
pub extern "C" fn inspect(id: u32) -> *const u32 {
    with(|s| {
        let State { world, out, .. } = s;
        let Some(c) = world
            .as_ref()
            .and_then(|w| w.creatures.iter().find(|c| c.id as u32 == id))
        else {
            return std::ptr::null();
        };
        out.clear();
        out.extend([c.age, c.generation]);
        out.extend([c.energy as f32, c.max_energy() as f32].map(f32::to_bits));
        out.extend(c.genome.traits.map(f32::to_bits));
        for h in std::iter::once(&c.hash).chain(&c.ancestors) {
            out.extend([(h >> 32) as u32, *h as u32]);
        }
        out.as_ptr()
    })
}
