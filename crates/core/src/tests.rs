use crate::genome::*;
use crate::migrant::PACKET_BYTES;
use crate::rng::Rng;
use crate::world::*;

#[test]
fn energy_is_conserved() {
    let mut w = World::new(Config::default(), 7);
    for _ in 0..5000 {
        w.step();
        let balance = w.energy_in - w.energy_out;
        assert!(
            (w.stored_energy() - balance).abs() < 1e-6,
            "tick {}: stored {} balance {}",
            w.tick,
            w.stored_energy(),
            balance
        );
    }
    assert!(w.creatures.iter().all(|c| c.energy > 0.0 && c.energy <= c.max_energy()));
}

#[test]
fn mutation_stays_in_bounds() {
    let mut rng = Rng::new(1);
    let mut g = Genome::random(&mut rng);
    for _ in 0..20_000 {
        g = g.mutated(&mut rng);
        assert!(g.weights.iter().all(|w| w.abs() <= WEIGHT_LIMIT));
        for (t, (lo, hi)) in g.traits.iter().zip(TRAIT_BOUNDS) {
            assert!(*t >= lo && *t <= hi);
        }
    }
}

#[test]
fn population_respects_cap() {
    let config = Config {
        influx: 200.0,
        population_cap: 120,
        founders: 120,
        ..Config::default()
    };
    let mut w = World::new(config, 3);
    for _ in 0..2000 {
        w.step();
        assert!(w.creatures.len() <= 120);
    }
}

#[test]
fn same_seed_same_history() {
    let run = || {
        let mut w = World::new(Config::default(), 11);
        for _ in 0..1000 {
            w.step();
        }
        (w.creatures.len(), w.energy_out.to_bits())
    };
    assert_eq!(run(), run());
}

#[test]
fn feeding_and_shelter_keep_the_ledger_balanced() {
    let ancestor = Genome::random(&mut Rng::new(5));
    let mut w = World::genesis(Config::default(), &ancestor, 5);
    for i in 0..600 {
        if i % 50 == 0 {
            w.feed(100.0, 100.0);
            w.build_shelter(500.0, 500.0);
        }
        w.step();
        assert!((w.stored_energy() - (w.energy_in - w.energy_out)).abs() < 1e-6);
        assert!(w.shelters.len() <= MAX_SHELTERS);
    }
    assert!(!w.feed(f32::NAN, 0.0));
    assert!(!w.build_shelter(0.0, f32::INFINITY));
}

#[test]
fn genome_bytes_are_validated() {
    let g = Genome::random(&mut Rng::new(2));
    let bytes = g.to_bytes();
    assert_eq!(Genome::from_bytes(&bytes).unwrap().hash(), g.hash());
    assert!(Genome::from_bytes(&bytes[1..]).is_none());
    for bad in [f32::NAN, f32::INFINITY, WEIGHT_LIMIT + 0.1] {
        let mut b = bytes;
        b[..4].copy_from_slice(&bad.to_le_bytes());
        assert!(Genome::from_bytes(&b).is_none(), "accepted {bad}");
    }
    let mut b = bytes;
    b[BYTES - 4..].copy_from_slice(&2.0f32.to_le_bytes());
    assert!(Genome::from_bytes(&b).is_none(), "accepted a trait out of range");
}

#[test]
fn children_remember_their_ancestors() {
    let mut w = World::new(Config::default(), 4);
    while !w.creatures.iter().any(|c| c.generation >= 3) {
        w.step();
        assert!(w.tick < 20_000);
    }
    let c = w.creatures.iter().find(|c| c.generation >= 3).unwrap();
    assert!(c.ancestors[..3].iter().all(|&h| h != 0));
    assert_eq!(c.ancestors[c.generation.min(16) as usize..].iter().filter(|&&h| h != 0).count(), 0);
}

fn emigrant(seed: u64) -> (World, Vec<u8>) {
    let mut w = World::new(Config::default(), seed);
    w.linked = true;
    w.epoch = 9;
    loop {
        w.step();
        if let Some((_, packet)) = w.take_emigrant() {
            return (w, packet);
        }
        assert!(w.tick < 5000, "nobody left");
    }
}

fn balanced(w: &World) -> bool {
    (w.stored_energy() - (w.energy_in - w.energy_out)).abs() < 1e-6
}

#[test]
fn migration_moves_a_creature_once() {
    let (from, packet) = emigrant(8);
    assert!(balanced(&from));
    let mut to = World::new(Config { founders: 10, ..Config::default() }, 2);
    to.epoch = 9;
    let before = to.creatures.len();
    let crossing = to.immigrate(&packet).expect("valid packet refused");
    assert_eq!((to.creatures.len(), crossing.hosts), (before + 1, 1));
    assert!(to.immigrate(&packet).is_none(), "replay accepted");
    assert!(balanced(&to));
}

#[test]
fn hostile_packets_are_refused() {
    let (_, packet) = emigrant(8);
    let mut to = World::new(Config { founders: 10, ..Config::default() }, 2);
    to.epoch = 8;
    assert!(to.immigrate(&packet).is_none(), "wrong epoch accepted");
    to.epoch = 9;
    assert!(to.immigrate(&packet[1..]).is_none());
    assert!(to.immigrate(&[0; 4096]).is_none());
    let poke = |at: usize, v: [u8; 4]| {
        let mut p = packet.clone();
        p[at..at + 4].copy_from_slice(&v);
        p
    };
    for (at, v) in [
        (0, [0; 4]),
        (16, f32::NAN.to_le_bytes()),
        (16, 1e9f32.to_le_bytes()),
        (16, (-1.0f32).to_le_bytes()),
        (20, u32::MAX.to_le_bytes()),
        (32, 4u32.to_le_bytes()),
        (36, 2.0f32.to_le_bytes()),
        (PACKET_BYTES - 4, f32::INFINITY.to_le_bytes()),
    ] {
        assert!(to.immigrate(&poke(at, v)).is_none(), "byte {at} accepted");
    }
    let mut full = World::new(Config { founders: 10, population_cap: 10, ..Config::default() }, 2);
    full.epoch = 9;
    assert!(full.immigrate(&packet).is_none(), "cap ignored");
}

#[test]
fn a_neutralized_output_is_silent_and_alone() {
    let mut rng = Rng::new(6);
    let original = Genome::random(&mut rng);
    let mut g = original.clone();
    g.neutralize_output(4);
    let input = [0.5; INPUTS];
    let (mut a, mut b) = ([0.0; HIDDEN], [0.0; HIDDEN]);
    let (before, after) = (original.think(&input, &mut a), g.think(&input, &mut b));
    assert_eq!(after[4], 0.0);
    assert_eq!(before[..4], after[..4]);
}

#[test]
fn kin_are_relatives_and_founders_are_not() {
    let ancestor = Genome::random(&mut Rng::new(5));
    let w = World::genesis(Config::default(), &ancestor, 5);
    let first = w.creatures[0].id;
    assert!(w.kin(first).is_empty(), "founders counted as family");
    let mut w = World::new(Config::default(), 4);
    let child = loop {
        w.step();
        let pair = w
            .creatures
            .iter()
            .find(|c| c.generation == 1 && w.creatures.iter().any(|p| p.hash == c.ancestors[0]));
        if let Some(c) = pair {
            break (c.id, c.ancestors[0]);
        }
        assert!(w.tick < 5000);
    };
    let parent = w.creatures.iter().find(|c| c.hash == child.1).unwrap().id;
    assert!(w.kin(child.0).contains(&parent));
    assert!(w.kin(parent).contains(&child.0));
    assert!(w.kin(0).is_empty());
}
