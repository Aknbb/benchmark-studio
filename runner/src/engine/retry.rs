use super::{
    cancelled, catalog, discover_gpus, fps_preflight, resume, run_schedule, AdapterIdentity,
    Catalog, GpuPass, GpuSelection, Pair, Step, Timing,
};
use crate::{err, preparation::Preparation, Cli, Result};
use chrono::{DateTime, Utc};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

pub(super) fn execute(
    mut cli: Cli,
    catalog: &Catalog,
    preparation: &mut Preparation,
) -> Result<bool> {
    preparation.start("recovery", None, None)?;
    let path = cli
        .resume
        .as_ref()
        .ok_or("Missing original benchmark session.")?;
    let numbers = cli
        .resume_slots
        .as_ref()
        .ok_or("Missing selected benchmark steps.")?;
    let (source, plan) = resume::SessionDirectory::open_for_retry(path, &cli.root)?;
    let method = plan.options.fps_method.key();
    let prior = resume::recover_preparing(
        &source.path.join("measurements"),
        &plan,
        method,
        preparation,
    )?;
    let mut unique = BTreeSet::new();
    let selected = numbers
        .iter()
        .map(|number| {
            let index = number
                .checked_sub(1)
                .ok_or("Invalid selected benchmark step.")?;
            let slot = plan
                .slots
                .get(index)
                .ok_or("Invalid selected benchmark step.")?;
            if !unique.insert(*number) || prior.deleted.contains(&index) {
                return err(format!("Benchmark step {number} cannot be retried."));
            }
            Ok(slot)
        })
        .collect::<Result<Vec<_>>>()?;
    if selected.is_empty() {
        return err("Select at least one benchmark step.");
    }
    let retry_of = resume::RetryOf {
        suite_id: plan.suite_id.clone(),
        slots: numbers.clone(),
    };
    cli.opts = plan.options.clone();
    cli.opts.output = None;
    cli.opts.comparison_seed = None;
    cli.benchmark_language.clone_from(&plan.language);
    let Some(gpus) = slots_gpus(&cli, &selected, preparation)? else {
        return Ok(false);
    };
    let steps = saved_steps(&cli, catalog, &selected, &gpus, false, true)?;
    let snapshots = resume::slots(&cli, &steps, preparation)?;
    for (current, saved) in snapshots.iter().zip(selected) {
        if let Some(difference) = current.difference(saved, true) {
            return err(format!("The selected benchmark's {difference} changed. Use the original setup or start a new benchmark."));
        }
    }
    preflight(&cli, &steps, preparation)?;
    if cancelled(&cli) {
        return Ok(false);
    }
    let id = crate::new_id()?;
    let started = DateTime::<Utc>::from(std::time::SystemTime::now());
    let output = resume::output(&cli, started, id);
    let new_session = resume::SessionDirectory::create(
        &cli,
        started,
        id,
        snapshots,
        Some(retry_of),
        preparation,
    )?;
    run_schedule(&cli, steps, id, output, Some(new_session), None)
}

pub(super) fn resume(
    cli: Cli,
    catalog: &Catalog,
    (directory, plan, id, _): (resume::SessionDirectory, resume::Plan, Uuid, DateTime<Utc>),
    preparation: &mut Preparation,
) -> Result<bool> {
    let selected: Vec<_> = plan.slots.iter().collect();
    let finalized = directory.path.join(format!("{id}.benchmark-suite.zip"));
    if !cli.repair && finalized.exists() {
        let archive = crate::package::verify(&finalized)?;
        if archive["suiteId"] == id.to_string()
            && archive["count"] == plan.slots.len()
            && archive["applicationId"].as_str() == plan.application_id()
        {
            return err("This benchmark is already complete. Its archive is available in the results folder.");
        }
        return err("The session already contains a conflicting final benchmark archive.");
    }
    let Some(gpus) = slots_gpus(&cli, &selected, preparation)? else {
        return Ok(false);
    };
    let steps = saved_steps(&cli, catalog, &selected, &gpus, true, true)?;
    let current_slots = resume::slots(&cli, &steps, preparation)?;
    if let Some((index, difference)) =
        current_slots
            .iter()
            .zip(&plan.slots)
            .enumerate()
            .find_map(|(index, (current, saved))| {
                current
                    .difference(saved, false)
                    .map(|item| (index + 1, item))
            })
    {
        return err(format!("Benchmark step {index}: the {difference} changed. Use the original setup or start a new benchmark."));
    }
    plan.check_environment(&cli, preparation)?;
    preflight(&cli, &steps, preparation)?;
    let output = directory.path.clone();
    let recovered = resume::recover_preparing(
        &output.join("measurements"),
        &plan,
        cli.opts.fps_method.key(),
        preparation,
    )?;
    if !recovered.deleted.is_empty() {
        return err(
            "A saved measurement was deleted. Retry the remaining steps or start a new benchmark.",
        );
    }
    preparation.finish()?;
    run_schedule(
        &cli,
        steps,
        id,
        output,
        Some((directory, plan)),
        Some(recovered),
    )
}

pub(super) fn restart(
    mut cli: Cli,
    catalog: &Catalog,
    preparation: &mut Preparation,
) -> Result<bool> {
    preparation.start("recovery", None, None)?;
    let path = cli.restart.as_ref().ok_or("Missing benchmark session.")?;
    let plan = resume::SessionDirectory::read_local(path, &cli.root)?;
    if catalog::require_all_scenarios(&cli.root)? && !super::policy::covers_plan(catalog, &plan) {
        return err(super::policy::INCOMPLETE);
    }
    cli.opts = plan.options.clone();
    let selected: Vec<_> = plan.slots.iter().collect();
    let Some(gpus) = slots_gpus(&cli, &selected, preparation)? else {
        return Ok(false);
    };
    let steps = saved_steps(&cli, catalog, &selected, &gpus, true, false)?;
    let snapshots = resume::slots(&cli, &steps, preparation)?;
    preflight(&cli, &steps, preparation)?;
    if cancelled(&cli) {
        return Ok(false);
    }
    let id = crate::new_id()?;
    let started = DateTime::<Utc>::from(std::time::SystemTime::now());
    let output = resume::output(&cli, started, id);
    let session =
        resume::SessionDirectory::create(&cli, started, id, snapshots, None, preparation)?;
    run_schedule(&cli, steps, id, output, Some(session), None)
}

fn restore_adapter<'a>(
    inventory: &'a [GpuPass],
    preference: super::GpuPreference,
    saved: &AdapterIdentity,
) -> Result<&'a AdapterIdentity> {
    let candidates: Vec<_> = inventory
        .iter()
        .filter(|pass| pass.preference == preference)
        .filter_map(|pass| pass.adapter.as_ref())
        .filter(|card| card.pnp_id == saved.pnp_id && card.name == saved.name)
        .collect();
    // Windows can assign the same physical adapter a new LUID after a reboot.
    if let Some(card) = candidates.iter().find(|card| card.luid == saved.luid) {
        return Ok(card);
    }
    if let [card] = candidates.as_slice() {
        return Ok(card);
    }
    err(format!(
        "The selected benchmark requires the original GPU: {}.",
        saved.name
    ))
}

fn slots_gpus(
    cli: &Cli,
    slots: &[&resume::Slot],
    preparation: &mut Preparation,
) -> Result<Option<Vec<GpuPass>>> {
    if cancelled(cli) {
        return Ok(None);
    }
    let inventory = if slots
        .iter()
        .any(|slot| !slot.settings["requestedAdapter"].is_null())
    {
        preparation.start("gpu_inventory", None, None)?;
        let Some(cards) = discover_gpus(cli)? else {
            return Ok(None);
        };
        cards
    } else {
        Vec::new()
    };
    let mut assignments = BTreeMap::new();
    let gpus = slots
        .iter()
        .map(|slot| {
            let value = &slot.settings["requestedGpu"];
            let GpuSelection::Preference(preference) =
                GpuSelection::from_option(value.as_str(), false)?
            else {
                return err("The saved GPU preference is invalid.");
            };
            let saved = &slot.settings["requestedAdapter"];
            let adapter = if saved.is_null() {
                None
            } else {
                let saved: AdapterIdentity = serde_json::from_value(saved.clone())?;
                let adapter = restore_adapter(&inventory, preference, &saved)?;
                let previous = assignments
                    .entry(&adapter.luid)
                    .or_insert_with(|| saved.luid.clone());
                if *previous != saved.luid {
                    return err(format!(
                        "The selected benchmark requires the original GPU: {}.",
                        saved.name
                    ));
                }
                Some(adapter.clone())
            };
            Ok(GpuPass {
                preference,
                adapter,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(Some(gpus))
}

fn saved_steps<'a>(
    cli: &Cli,
    catalog: &'a Catalog,
    slots: &[&resume::Slot],
    gpus: &'a [GpuPass],
    restore_comparison: bool,
    require_same_versions: bool,
) -> Result<Vec<Step<'a>>> {
    let mut gpu_positions = BTreeMap::new();
    let mut gpu_targets = BTreeMap::new();
    let mut target_positions = BTreeMap::new();
    for (slot, gpu) in slots.iter().zip(gpus) {
        let gpu = (
            gpu.preference.key(),
            gpu.adapter.as_ref().map(|a| a.luid.as_str()),
        );
        let target = slot.target["id"]
            .as_str()
            .ok_or("Invalid saved benchmark target.")?;
        let next_gpu = gpu_positions.len() + 1;
        gpu_positions.entry(gpu).or_insert(next_gpu);
        let targets = gpu_targets.entry(gpu).or_insert(0usize);
        let position = target_positions.entry((gpu, target)).or_insert_with(|| {
            *targets += 1;
            (*targets, 0usize, 0usize)
        });
        position.1 += 1;
    }
    slots
        .iter()
        .zip(gpus)
        .enumerate()
        .map(|(index, (slot, gpu))| {
            let target = catalog
                .targets
                .iter()
                .find(|target| slot.target["id"] == target.id)
                .ok_or("The saved benchmark target is unavailable.")?;
            let scenario = catalog
                .scenarios
                .iter()
                .find(|scenario| slot.scenario["id"] == scenario.id)
                .ok_or("The saved benchmark scenario is unavailable.")?;
            if require_same_versions {
                if slot.target["kind"] != target.kind || slot.target["version"] != target.version {
                    return err("The installed application version differs from the saved benchmark.");
                }
                if slot.scenario["version"] != scenario.version || slot.application_id != scenario.application_id {
                    return err("The installed scenario version differs from the saved benchmark.");
                }
            }
            if !scenario.supports(target)
                || (cli.opts.fps_method.key() == "custom" && target.frame_report_source.is_none())
            {
                return err("The installed application and scenario no longer support the saved benchmark settings.");
            }
            let millis = |field: &str| {
                slot.settings[field]
                    .as_u64()
                    .ok_or("Missing saved benchmark timing.")
            };
            let warm = millis("warmupMs")?;
            let duration = millis("durationMs")?;
            let capture = millis("captureMs")?;
            catalog::timing(warm, duration, capture)?;
            let gpu_key = (
                gpu.preference.key(),
                gpu.adapter.as_ref().map(|a| a.luid.as_str()),
            );
            let position = target_positions
                .get_mut(&(gpu_key, target.id.as_str()))
                .ok_or("Invalid saved benchmark target position.")?;
            position.2 += 1;
            let comparison = restore_comparison.then(|| &slot.settings["comparison"]);
            let comparison_seed = comparison
                .and_then(|value| value["seed"].as_u64())
                .and_then(|seed| u32::try_from(seed).ok());
            let repetition = comparison
                .and_then(|value| value["repetition"].as_u64())
                .and_then(|repetition| usize::try_from(repetition).ok())
                .unwrap_or(1);
            Ok(Step {
                pair: Pair {
                    target,
                    scenario,
                    timing: Timing {
                        warm,
                        duration,
                        capture,
                    },
                },
                gpu,
                number: index + 1,
                gpu_number: gpu_positions[&gpu_key],
                gpu_count: gpu_positions.len(),
                target_number: position.0,
                target_count: gpu_targets[&gpu_key],
                scenario_number: position.2,
                scenario_count: position.1,
                repetition,
                comparison_seed,
            })
        })
        .collect()
}

fn preflight(cli: &Cli, steps: &[Step<'_>], preparation: &mut Preparation) -> Result<()> {
    let pairs: Vec<_> = steps.iter().map(|step| step.pair).collect();
    fps_preflight(cli, &pairs, preparation)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{parse_gpu_inventory, GpuPreference};

    #[test]
    fn resumes_with_a_new_gpu_luid_only_for_an_unambiguous_match() -> Result<()> {
        let inventory = parse_gpu_inventory(
            r#"[
            {"name":"GPU A","luid":"0x00000000_0x00000002","integrated":false,"pnpId":"PCI A"},
            {"name":"GPU A","luid":"0x00000000_0x00000003","integrated":false,"pnpId":"PCI A"}
        ]"#,
        )?;
        let mut saved = inventory[0].adapter.clone().unwrap();
        assert_eq!(
            restore_adapter(&inventory, GpuPreference::Discrete, &saved)?.luid,
            saved.luid
        );
        saved.luid = "0x00000000_0x00000001".into();
        assert!(restore_adapter(&inventory, GpuPreference::Discrete, &saved).is_err());
        assert_eq!(
            restore_adapter(&inventory[..1], GpuPreference::Discrete, &saved)?.luid,
            "0x00000000_0x00000002"
        );
        assert!(restore_adapter(&inventory[..1], GpuPreference::Integrated, &saved).is_err());
        Ok(())
    }
}
