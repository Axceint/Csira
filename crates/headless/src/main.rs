use csira_core::genome::{Genome, TRAITS};
use csira_core::rng::Rng;
use csira_core::world::{Config, World};
use std::fmt::Write as _;

const SAMPLE_EVERY: u64 = 1000;
const MAX_TICKS: u64 = 40_000_000;
const ASSAY_SUBJECTS: usize = 200;
const ASSAY_TICKS: u64 = 3000;

struct Args {
    seeds: u64,
    generations: u32,
    out: String,
    /// Where to save one evolved genome from seed 1.
    ancestor: Option<String>,
}

fn parse() -> Args {
    let mut args = Args {
        seeds: 10,
        generations: 10_000,
        out: "runs".into(),
        ancestor: None,
    };
    let mut it = std::env::args().skip(1);
    while let Some(flag) = it.next() {
        let value = it.next().unwrap_or_else(|| panic!("{flag} needs a value"));
        match flag.as_str() {
            "--seeds" => args.seeds = value.parse().expect("--seeds"),
            "--generations" => args.generations = value.parse().expect("--generations"),
            "--out" => args.out = value,
            "--ancestor" => args.ancestor = Some(value),
            _ => panic!("unknown flag {flag}; use --seeds, --generations, --out, --ancestor"),
        }
    }
    args
}

fn diversity(w: &World, rng: &mut Rng) -> f32 {
    let n = w.creatures.len();
    if n < 2 {
        return 0.0;
    }
    let pairs = 100;
    let sum: f32 = (0..pairs)
        .map(|_| {
            let a = rng.below(n);
            let b = (a + 1 + rng.below(n - 1)) % n;
            w.creatures[a].genome.distance(&w.creatures[b].genome)
        })
        .sum();
    sum / pairs as f32
}

fn assay_world(genomes: &[Genome], seed: u64) -> World {
    let config = Config {
        initial_food: 300,
        ..Config::default()
    };
    World::with_genomes(config, genomes.to_vec(), Rng::new(seed))
}

/// Pellets eaten per creature per 1000 ticks.
fn intake(genomes: &[Genome], blind: bool) -> f64 {
    let mut w = assay_world(genomes, 99);
    w.blind = blind;
    for _ in 0..ASSAY_TICKS {
        w.step_assay();
    }
    let eaten: u64 = w.creatures.iter().map(|c| c.eaten as u64).sum();
    eaten as f64 / w.creatures.len() as f64 / ASSAY_TICKS as f64 * 1000.0
}

fn trajectories(label: &str, genomes: &[Genome], out: &mut String) {
    let mut w = assay_world(&genomes[..12], 5);
    for tick in 0..900 {
        w.step_assay();
        for c in &w.creatures {
            writeln!(out, "{label},{},{tick},{:.1},{:.1}", c.id, c.x, c.y).unwrap();
        }
    }
}

struct Report {
    seed: u64,
    survived: bool,
    ticks: u64,
    generation: u32,
    population: usize,
    evolved: f64,
    random: f64,
    random_brain: f64,
    blind: f64,
    traits: [f32; TRAITS],
}

fn run(seed: u64, args: &Args) -> Report {
    let mut w = World::new(Config::default(), seed);
    let mut stats_rng = Rng::new(seed ^ 0x5151);
    let mut csv = String::from(
        "tick,generation,population,food,diversity,size,speed,sense,metabolism,color\n",
    );
    let csv_path = format!("{}/seed-{seed}.csv", args.out);
    let mut generation = 0;
    while !w.creatures.is_empty() && generation < args.generations && w.tick < MAX_TICKS {
        w.step();
        if w.tick % SAMPLE_EVERY == 0 && !w.creatures.is_empty() {
            generation = w.median_generation();
            let n = w.creatures.len() as f32;
            write!(
                csv,
                "{},{},{},{},{:.4}",
                w.tick,
                generation,
                n,
                w.food.len(),
                diversity(&w, &mut stats_rng)
            )
            .unwrap();
            for t in 0..TRAITS {
                let mean: f32 = w.creatures.iter().map(|c| c.genome.traits[t]).sum::<f32>() / n;
                write!(csv, ",{mean:.3}").unwrap();
            }
            csv.push('\n');
            // Written as it grows, so an interrupted run still leaves data.
            if w.tick % (SAMPLE_EVERY * 100) == 0 {
                std::fs::write(&csv_path, &csv).expect("write csv");
            }
        }
    }
    std::fs::write(&csv_path, csv).expect("write csv");

    let mut report = Report {
        seed,
        survived: !w.creatures.is_empty() && generation >= args.generations,
        ticks: w.tick,
        generation,
        population: w.creatures.len(),
        evolved: 0.0,
        random: 0.0,
        random_brain: 0.0,
        blind: 0.0,
        traits: [0.0; TRAITS],
    };
    if w.creatures.is_empty() {
        return report;
    }
    let evolved: Vec<Genome> = (0..ASSAY_SUBJECTS)
        .map(|_| w.creatures[stats_rng.below(w.creatures.len())].genome.clone())
        .collect();
    if let (1, Some(path)) = (seed, &args.ancestor) {
        // One patch puts no selection on "migrate", so what it drifted to means nothing.
        let mut ancestor = evolved[0].clone();
        ancestor.neutralize_output(4);
        std::fs::write(path, ancestor.to_bytes()).expect("write ancestor");
    }
    let random: Vec<Genome> = (0..ASSAY_SUBJECTS)
        .map(|_| Genome::random(&mut stats_rng))
        .collect();
    // Evolved bodies with random weights separates behaviour from body traits.
    let random_brain: Vec<Genome> = evolved
        .iter()
        .zip(&random)
        .map(|(e, r)| Genome {
            weights: r.weights,
            traits: e.traits,
        })
        .collect();
    report.evolved = intake(&evolved, false);
    report.random = intake(&random, false);
    report.random_brain = intake(&random_brain, false);
    report.blind = intake(&evolved, true);
    for t in 0..TRAITS {
        report.traits[t] =
            evolved.iter().map(|g| g.traits[t]).sum::<f32>() / evolved.len() as f32;
    }
    let mut traj = String::from("group,id,tick,x,y\n");
    trajectories("random", &random, &mut traj);
    trajectories("evolved", &evolved, &mut traj);
    std::fs::write(format!("{}/traj-{seed}.csv", args.out), traj).expect("write trajectories");
    report
}

fn main() {
    let args = parse();
    std::fs::create_dir_all(&args.out).expect("create output directory");
    let start = std::time::Instant::now();
    let reports: Vec<Report> = std::thread::scope(|s| {
        let handles: Vec<_> = (1..=args.seeds)
            .map(|seed| {
                let args = &args;
                s.spawn(move || run(seed, args))
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });

    let mut summary = String::from(
        "seed,survived,ticks,generation,population,intake_evolved,intake_random,intake_random_brain,intake_blind,size,speed,sense,metabolism,color\n",
    );
    for r in &reports {
        write!(
            summary,
            "{},{},{},{},{},{:.2},{:.2},{:.2},{:.2}",
            r.seed,
            r.survived,
            r.ticks,
            r.generation,
            r.population,
            r.evolved,
            r.random,
            r.random_brain,
            r.blind
        )
        .unwrap();
        for t in r.traits {
            write!(summary, ",{t:.2}").unwrap();
        }
        summary.push('\n');
    }
    std::fs::write(format!("{}/summary.csv", args.out), &summary).expect("write summary");
    print!("{summary}");
    let survived = reports.iter().filter(|r| r.survived).count();
    println!(
        "survived {survived}/{} in {:.0} s",
        reports.len(),
        start.elapsed().as_secs_f64()
    );
}
