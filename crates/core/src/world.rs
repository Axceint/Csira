use crate::genome::*;
use crate::migrant::{Migrant, ENERGY_CAP};
use crate::rng::Rng;
use std::f32::consts::TAU;

const CELL: f32 = 62.5;
const FOOD_ENERGY: f64 = 20.0;
const EAT_COST: f64 = 0.02;
const BIRTH_COST: f64 = 4.0;
const BIRTH_FRACTION: f64 = 0.35;
/// Fixed part of the breeding threshold, so tiny bodies are not free to copy.
const BIRTH_FLOOR: f64 = 20.0;
const MATURITY: u32 = 90;
/// Age at which upkeep has doubled.
const AGE_SCALE: f32 = 700.0;
/// How much larger a creature must be to eat another.
const PREY_RATIO: f32 = 1.25;
const PREY_YIELD: f64 = 0.7;
const MAX_TURN: f32 = 0.35;
/// Ancestor hashes each creature carries, parent first. Zero means none.
pub const ANCESTORS: usize = 16;
pub const SHELTER_RADIUS: f32 = 60.0;
pub const SHELTER_TICKS: u32 = 1200;
pub const MAX_SHELTERS: usize = 3;
/// Fraction of upkeep paid inside a shelter.
const SHELTER_UPKEEP: f32 = 0.6;
const FEED_PELLETS: usize = 5;
/// Generations back that still count as family.
const KIN_DEPTH: usize = 4;
/// A creature can only leave from this close to an edge.
const EDGE_MARGIN: f32 = 40.0;
/// Ticks between departures.
const EMIGRATION_COOLDOWN: u32 = 60;
/// Per-tick chance near an edge at a neutral migrate output.
const MIGRATE_RATE: f32 = 0.0001;
/// Recently accepted migrant ids, to drop replays.
const REMEMBERED: usize = 1024;
/// Unreported first births kept for the fossil log.
const FOSSIL_BUFFER: usize = 512;

#[derive(Clone)]
pub struct Config {
    pub side: f32,
    /// Energy entering the patch per tick, before climate.
    pub influx: f64,
    pub max_food: usize,
    pub population_cap: usize,
    /// Ticks per day-night cycle.
    pub day_length: u64,
    pub founders: usize,
    pub initial_food: usize,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            side: 1000.0,
            influx: 35.0,
            max_food: 600,
            population_cap: 500,
            day_length: 20_000,
            founders: 500,
            initial_food: 500,
        }
    }
}

pub struct Creature {
    pub id: u64,
    pub x: f32,
    pub y: f32,
    pub heading: f32,
    pub energy: f64,
    pub age: u32,
    pub generation: u32,
    pub genome: Genome,
    pub eaten: u32,
    pub hosts: u32,
    bred: bool,
    pub hash: u64,
    pub ancestors: [u64; ANCESTORS],
    hidden: [f32; HIDDEN],
    cooldown: u32,
    dead: bool,
}

impl Creature {
    pub fn max_energy(&self) -> f64 {
        let s = self.genome.traits[SIZE] as f64;
        100.0 * s * s
    }
}

pub struct Food {
    pub x: f32,
    pub y: f32,
    eaten: bool,
}

pub struct Shelter {
    pub x: f32,
    pub y: f32,
    pub ticks_left: u32,
}

struct Grid {
    n: usize,
    cells: Vec<Vec<u32>>,
}

impl Grid {
    fn new(side: f32) -> Self {
        let n = ((side / CELL) as usize).max(1);
        Grid {
            n,
            cells: vec![Vec::new(); n * n],
        }
    }

    fn cell(&self, v: f32, side: f32) -> usize {
        ((v / side * self.n as f32) as usize).min(self.n - 1)
    }

    fn clear(&mut self) {
        self.cells.iter_mut().for_each(Vec::clear);
    }

    fn insert(&mut self, i: usize, x: f32, y: f32, side: f32) {
        let c = self.cell(y, side) * self.n + self.cell(x, side);
        self.cells[c].push(i as u32);
    }

    /// Calls `f` for every index whose cell is within `radius` of (x, y).
    fn near(&self, x: f32, y: f32, radius: f32, side: f32, mut f: impl FnMut(usize)) {
        let n = self.n as isize;
        let r = (radius / (side / self.n as f32)).ceil() as isize;
        let span = (2 * r + 1).min(n);
        let (cx, cy) = (self.cell(x, side) as isize, self.cell(y, side) as isize);
        for dy in 0..span {
            for dx in 0..span {
                let gx = (cx - r + dx).rem_euclid(n);
                let gy = (cy - r + dy).rem_euclid(n);
                for &i in &self.cells[(gy * n + gx) as usize] {
                    f(i as usize);
                }
            }
        }
    }
}

/// Shortest signed offset on a torus.
fn wrap_delta(d: f32, side: f32) -> f32 {
    if d > side * 0.5 {
        d - side
    } else if d < -side * 0.5 {
        d + side
    } else {
        d
    }
}

/// A border crossing, for the host to draw.
#[derive(Clone, Copy)]
pub struct Crossing {
    pub x: f32,
    pub y: f32,
    pub generation: u32,
    pub hosts: u32,
}

pub struct World {
    pub config: Config,
    pub creatures: Vec<Creature>,
    pub food: Vec<Food>,
    pub shelters: Vec<Shelter>,
    /// (hash, parent hash) of creatures that have just reproduced for the first time.
    pub fossils: Vec<(u64, u64)>,
    /// Species epoch; migrants from any other are refused.
    pub epoch: u32,
    /// True while at least one peer can receive emigrants.
    pub linked: bool,
    departure: Option<(Crossing, Vec<u8>)>,
    departure_wait: u32,
    seen: std::collections::VecDeque<u64>,
    /// Time of day in [0, 1) supplied by the host; the tick count is used when unset.
    pub clock: Option<f32>,
    pub tick: u64,
    /// Hides food and neighbours from every brain; reach is unchanged.
    pub blind: bool,
    /// Total energy that has entered, including the founding stock.
    pub energy_in: f64,
    /// Total energy lost as heat.
    pub energy_out: f64,
    reservoir: f64,
    rng: Rng,
    next_id: u64,
    food_grid: Grid,
    creature_grid: Grid,
}

impl World {
    pub fn new(config: Config, seed: u64) -> Self {
        let mut rng = Rng::new(seed);
        let genomes: Vec<Genome> = (0..config.founders).map(|_| Genome::random(&mut rng)).collect();
        Self::with_genomes(config, genomes, rng)
    }

    pub fn with_genomes(config: Config, genomes: Vec<Genome>, rng: Rng) -> Self {
        let mut w = World {
            food_grid: Grid::new(config.side),
            creature_grid: Grid::new(config.side),
            creatures: Vec::new(),
            food: Vec::new(),
            shelters: Vec::new(),
            fossils: Vec::new(),
            epoch: 0,
            linked: false,
            departure: None,
            departure_wait: 0,
            seen: Default::default(),
            clock: None,
            tick: 0,
            blind: false,
            energy_in: 0.0,
            energy_out: 0.0,
            reservoir: 0.0,
            rng,
            next_id: 0,
            config,
        };
        for genome in genomes {
            let (x, y) = (w.rng.range(0.0, w.config.side), w.rng.range(0.0, w.config.side));
            let mut c = w.spawn(genome, x, y, 0.0, 0);
            c.energy = c.max_energy() * 0.5;
            w.energy_in += c.energy;
            w.creatures.push(c);
        }
        for _ in 0..w.config.initial_food {
            w.add_food();
            w.energy_in += FOOD_ENERGY;
        }
        w
    }

    fn spawn(&mut self, genome: Genome, x: f32, y: f32, energy: f64, generation: u32) -> Creature {
        self.next_id += 1;
        let genome_hash = genome.hash();
        Creature {
            id: self.next_id,
            x,
            y,
            heading: self.rng.range(0.0, TAU),
            energy,
            age: 0,
            generation,
            genome,
            eaten: 0,
            hosts: 0,
            bred: false,
            hash: genome_hash,
            ancestors: [0; ANCESTORS],
            hidden: [0.0; HIDDEN],
            cooldown: 0,
            dead: false,
        }
    }

    /// A population descended from one ancestor, with staggered ages.
    pub fn genesis(config: Config, ancestor: &Genome, seed: u64) -> Self {
        let mut rng = Rng::new(seed);
        let genomes: Vec<Genome> = (0..config.founders).map(|_| ancestor.mutated(&mut rng)).collect();
        let mut w = Self::with_genomes(config, genomes, rng);
        let root = ancestor.hash();
        for c in &mut w.creatures {
            c.ancestors[0] = root;
            c.age = w.rng.below(AGE_SCALE as usize) as u32;
        }
        w
    }

    /// Drops a few pellets around (x, y). Returns false when the patch is already full.
    pub fn feed(&mut self, x: f32, y: f32) -> bool {
        if !(x.is_finite() && y.is_finite()) || self.food.len() + FEED_PELLETS > self.config.max_food {
            return false;
        }
        let side = self.config.side;
        for _ in 0..FEED_PELLETS {
            let px = (x + self.rng.range(-25.0, 25.0)).rem_euclid(side);
            let py = (y + self.rng.range(-25.0, 25.0)).rem_euclid(side);
            self.food.push(Food { x: px, y: py, eaten: false });
            self.energy_in += FOOD_ENERGY;
        }
        true
    }

    /// Returns false when the patch already has all the shelters it can hold.
    pub fn build_shelter(&mut self, x: f32, y: f32) -> bool {
        if !(x.is_finite() && y.is_finite()) || self.shelters.len() >= MAX_SHELTERS {
            return false;
        }
        let side = self.config.side;
        self.shelters.push(Shelter {
            x: x.rem_euclid(side),
            y: y.rem_euclid(side),
            ticks_left: SHELTER_TICKS,
        });
        true
    }

    /// The creature that left this tick, if any. It is already gone from the patch,
    /// so losing the returned packet loses the creature.
    pub fn take_emigrant(&mut self) -> Option<(Crossing, Vec<u8>)> {
        self.departure.take()
    }

    /// Admits a packet from a peer, or returns None and changes nothing.
    pub fn immigrate(&mut self, bytes: &[u8]) -> Option<Crossing> {
        let m = Migrant::decode(bytes)?;
        if m.epoch != self.epoch
            || self.seen.contains(&m.id)
            || self.creatures.len() >= self.config.population_cap
        {
            return None;
        }
        if self.seen.len() == REMEMBERED {
            self.seen.pop_front();
        }
        self.seen.push_back(m.id);

        // Arrives through the edge opposite the one it left by, heading inward.
        let side = self.config.side;
        let at = (m.along * side).clamp(0.0, side - 1.0);
        let (x, y, heading) = match m.side {
            0 => (side - 2.0, at, TAU * 0.5),
            1 => (2.0, at, 0.0),
            2 => (at, side - 2.0, TAU * 0.75),
            _ => (at, 2.0, TAU * 0.25),
        };
        let mut c = self.spawn(m.genome, x, y, 0.0, m.generation);
        c.heading = heading;
        c.energy = (m.energy as f64).min(c.max_energy());
        c.age = m.age;
        c.hosts = (m.hosts + 1).min(u16::MAX as u32);
        c.ancestors = m.ancestors;
        self.energy_in += c.energy;
        let crossing = Crossing {
            x,
            y,
            generation: c.generation,
            hosts: c.hosts,
        };
        self.creatures.push(c);
        Some(crossing)
    }

    /// Removes creature `i` into a departure packet.
    fn depart(&mut self, i: usize) {
        let side = self.config.side;
        let id = self.rng.next_u64();
        let c = &mut self.creatures[i];
        let gaps = [c.x, side - c.x, c.y, side - c.y];
        let edge = (0..4).min_by(|&a, &b| gaps[a].total_cmp(&gaps[b])).unwrap_or(0);
        if gaps[edge] > EDGE_MARGIN {
            return;
        }
        let packet = Migrant {
            epoch: self.epoch,
            id,
            energy: (c.energy as f32).min(ENERGY_CAP),
            age: c.age,
            generation: c.generation,
            hosts: c.hosts,
            side: edge as u32,
            along: (if edge < 2 { c.y } else { c.x } / side).clamp(0.0, 1.0),
            ancestors: c.ancestors,
            genome: c.genome.clone(),
        };
        let crossing = Crossing {
            x: c.x,
            y: c.y,
            generation: c.generation,
            hosts: c.hosts,
        };
        self.energy_out += c.energy;
        c.energy = 0.0;
        c.dead = true;
        self.departure = Some((crossing, packet.encode()));
        self.departure_wait = EMIGRATION_COOLDOWN;
    }

    /// Ids of the living who share a recent forebear with creature `id`, or descend
    /// from it or it from them. The founding ancestor is common to all and does not count.
    pub fn kin(&self, id: u64) -> Vec<u64> {
        // Entry `generation` of the list is the founding ancestor, so stop short of it.
        let family = |c: &Creature| {
            let back = (c.generation as usize).min(KIN_DEPTH);
            std::iter::once(c.hash).chain(c.ancestors.into_iter().take(back))
        };
        let Some(me) = self.creatures.iter().find(|c| c.id == id) else {
            return Vec::new();
        };
        let mine: Vec<u64> = family(me).filter(|&h| h != 0).collect();
        self.creatures
            .iter()
            .filter(|c| c.id != id && family(c).any(|h| mine.contains(&h)))
            .map(|c| c.id)
            .collect()
    }

    fn add_food(&mut self) {
        let x = self.rng.range(0.0, self.config.side);
        let y = self.rng.range(0.0, self.config.side);
        self.food.push(Food { x, y, eaten: false });
    }

    /// Sum of all energy currently held in the patch.
    pub fn stored_energy(&self) -> f64 {
        self.reservoir
            + self.food.len() as f64 * FOOD_ENERGY
            + self.creatures.iter().map(|c| c.energy).sum::<f64>()
    }

    /// Time of day as a fraction in [0, 1).
    pub fn time_of_day(&self) -> f32 {
        self.clock.unwrap_or_else(|| {
            (self.tick % self.config.day_length) as f32 / self.config.day_length as f32
        })
    }

    pub fn step(&mut self) {
        self.advance(false);
    }

    /// Behaviour measurement: nobody ages, dies or breeds, and food stays stocked.
    pub fn step_assay(&mut self) {
        self.advance(true);
    }

    fn advance(&mut self, assay: bool) {
        let side = self.config.side;
        let tod = self.time_of_day();
        let (tod_sin, tod_cos) = (tod * TAU).sin_cos();
        let move_climate = 1.0 - 0.3 * tod_sin as f64;

        if assay {
            while self.food.len() < self.config.initial_food {
                self.add_food();
            }
        } else if self.food.len() < self.config.max_food {
            let inflow = self.config.influx * (1.0 + 0.4 * tod_sin as f64);
            self.reservoir += inflow;
            self.energy_in += inflow;
            while self.reservoir >= FOOD_ENERGY && self.food.len() < self.config.max_food {
                self.reservoir -= FOOD_ENERGY;
                self.add_food();
            }
        }

        self.food_grid.clear();
        for (i, f) in self.food.iter().enumerate() {
            self.food_grid.insert(i, f.x, f.y, side);
        }
        self.creature_grid.clear();
        for (i, c) in self.creatures.iter().enumerate() {
            self.creature_grid.insert(i, c.x, c.y, side);
        }

        let mut births: Vec<Creature> = Vec::new();
        self.departure_wait = self.departure_wait.saturating_sub(1);
        let population = self.creatures.len();

        for i in 0..population {
            if self.creatures[i].dead {
                continue;
            }
            let (x, y, heading, size, sense) = {
                let c = &self.creatures[i];
                let t = &c.genome.traits;
                (c.x, c.y, c.heading, t[SIZE], t[SENSE])
            };

            // Nearest food and nearest neighbour as (distance^2, index, dx, dy).
            let mut food: Option<(f32, usize, f32, f32)> = None;
            let sense2 = sense * sense;
            self.food_grid.near(x, y, sense, side, |j| {
                let f = &self.food[j];
                if f.eaten {
                    return;
                }
                let dx = wrap_delta(f.x - x, side);
                let dy = wrap_delta(f.y - y, side);
                let d2 = dx * dx + dy * dy;
                if d2 < sense2 && food.map_or(true, |b| d2 < b.0) {
                    food = Some((d2, j, dx, dy));
                }
            });
            let mut other: Option<(f32, usize, f32, f32)> = None;
            self.creature_grid.near(x, y, sense, side, |j| {
                let o = &self.creatures[j];
                if j == i || o.dead {
                    return;
                }
                let dx = wrap_delta(o.x - x, side);
                let dy = wrap_delta(o.y - y, side);
                let d2 = dx * dx + dy * dy;
                if d2 < sense2 && other.map_or(true, |b| d2 < b.0) {
                    other = Some((d2, j, dx, dy));
                }
            });

            // Direction in the creature's own frame, stronger when closer.
            let (sin, cos) = heading.sin_cos();
            let relative = |hit: Option<(f32, usize, f32, f32)>| match hit {
                Some((d2, _, dx, dy)) => {
                    let d = d2.sqrt().max(1e-3);
                    let k = (1.0 - d / sense) / d;
                    ((dx * cos + dy * sin) * k, (dy * cos - dx * sin) * k)
                }
                None => (0.0, 0.0),
            };
            let (food_ahead, food_side) = relative(food);
            let (other_ahead, other_side) = relative(other);
            let ratio = other.map_or(0.0, |(_, j, _, _)| {
                (self.creatures[j].genome.traits[SIZE] / size - 1.0).clamp(-1.0, 1.0)
            });

            let c = &mut self.creatures[i];
            let mut input = [
                food_ahead,
                food_side,
                other_ahead,
                other_side,
                ratio,
                (c.energy / c.max_energy()) as f32,
                tod_sin,
                tod_cos,
            ];
            if self.blind {
                input[..5].fill(0.0);
            }
            // Outputs: turn, thrust, eat, reproduce, migrate (migrate).
            let out = c.genome.think(&input, &mut c.hidden);
            let metabolism = c.genome.traits[METABOLISM];

            c.heading = (c.heading + out[0] * MAX_TURN).rem_euclid(TAU);
            let v = out[1].max(0.0) * c.genome.traits[SPEED] * metabolism.sqrt();
            let (sin, cos) = c.heading.sin_cos();
            c.x = (c.x + cos * v).rem_euclid(side);
            c.y = (c.y + sin * v).rem_euclid(side);
            c.cooldown = c.cooldown.saturating_sub(1);
            c.age += 1;

            let aging = if assay {
                0.0
            } else {
                (c.age as f32 / AGE_SCALE).powi(2)
            };
            let sheltered = self.shelters.iter().any(|s| {
                let dx = wrap_delta(s.x - c.x, side);
                let dy = wrap_delta(s.y - c.y, side);
                dx * dx + dy * dy <= SHELTER_RADIUS * SHELTER_RADIUS
            });
            let shelter = if sheltered { SHELTER_UPKEEP } else { 1.0 };
            let upkeep =
                (shelter * (0.035 * metabolism * size * (1.0 + aging) + 0.0002 * sense)) as f64;
            let mut cost = upkeep + (0.012 * size * v * v) as f64 * move_climate;

            if out[2] > 0.0 && c.cooldown == 0 {
                c.cooldown = (8.0 / metabolism).round() as u32;
                cost += EAT_COST;
                let reach = 5.0 * size + 3.0;
                let (cx, cy) = (c.x, c.y);
                let within = |px: f32, py: f32| {
                    let dx = wrap_delta(px - cx, side);
                    let dy = wrap_delta(py - cy, side);
                    dx * dx + dy * dy <= reach * reach
                };
                // Reach is checked from the position after moving.
                let pellet = food.filter(|&(_, j, _, _)| within(self.food[j].x, self.food[j].y));
                if let Some((_, j, _, _)) = pellet {
                    self.food[j].eaten = true;
                    c.eaten += 1;
                    let room = (c.max_energy() - c.energy).max(0.0);
                    let gain = FOOD_ENERGY.min(room);
                    c.energy += gain;
                    self.energy_out += FOOD_ENERGY - gain;
                } else if let Some((_, j, _, _)) = other {
                    let prey = &self.creatures[j];
                    if !assay
                        && !prey.dead
                        && size > prey.genome.traits[SIZE] * PREY_RATIO
                        && within(prey.x, prey.y)
                    {
                        let meat = prey.energy;
                        self.creatures[j].energy = 0.0;
                        self.creatures[j].dead = true;
                        let c = &mut self.creatures[i];
                        let gain = (meat * PREY_YIELD).min((c.max_energy() - c.energy).max(0.0));
                        c.energy += gain;
                        self.energy_out += meat - gain;
                    }
                }
            }

            let c = &mut self.creatures[i];
            if assay {
                c.energy = c.max_energy() * 0.5;
                continue;
            }
            let paid = cost.min(c.energy);
            c.energy -= paid;
            self.energy_out += paid;
            if c.energy <= 0.0 {
                c.dead = true;
                continue;
            }

            // The migrate output is a tendency, not a switch: it sets the chance of leaving.
            if self.linked
                && c.age >= MATURITY
                && self.departure_wait == 0
                && self.rng.f32() < (out[4] + 1.0) * MIGRATE_RATE
            {
                self.depart(i);
                if self.creatures[i].dead {
                    continue;
                }
            }
            let c = &mut self.creatures[i];

            if out[3] > 0.0
                && c.age >= MATURITY
                && c.energy >= BIRTH_FLOOR + c.max_energy() * BIRTH_FRACTION
                && population + births.len() < self.config.population_cap
            {
                c.energy -= BIRTH_COST.min(c.energy);
                self.energy_out += BIRTH_COST;
                if !c.bred {
                    c.bred = true;
                    if self.fossils.len() < FOSSIL_BUFFER {
                        self.fossils.push((c.hash, c.ancestors[0]));
                    }
                }
                let share = c.energy * 0.5;
                c.energy -= share;
                let (x, y, generation, hosts) = (c.x, c.y, c.generation + 1, c.hosts);
                let genome = c.genome.mutated(&mut self.rng);
                let mut ancestors = [0; ANCESTORS];
                ancestors[0] = c.hash;
                ancestors[1..].copy_from_slice(&c.ancestors[..ANCESTORS - 1]);
                let mut child = self.spawn(genome, x, y, share, generation);
                // A small child cannot hold all of a large parent's gift.
                let spill = (child.energy - child.max_energy()).max(0.0);
                child.energy -= spill;
                self.energy_out += spill;
                child.ancestors = ancestors;
                child.hosts = hosts;
                births.push(child);
            }
        }

        self.food.retain(|f| !f.eaten);
        for s in &mut self.shelters {
            s.ticks_left = s.ticks_left.saturating_sub(1);
        }
        self.shelters.retain(|s| s.ticks_left > 0);
        self.creatures.retain(|c| !c.dead);
        self.creatures.append(&mut births);
        self.tick += 1;
    }

    pub fn median_generation(&self) -> u32 {
        let mut g: Vec<u32> = self.creatures.iter().map(|c| c.generation).collect();
        if g.is_empty() {
            return 0;
        }
        let mid = g.len() / 2;
        *g.select_nth_unstable(mid).1
    }
}
