use super::{resume::Plan, selected, Catalog, FpsMethod, Options, Pair, Target};
use std::collections::HashSet;

pub(super) const INCOMPLETE: &str =
    "All compatible scenarios are required. Start a full benchmark or resume its saved plan.";

// Validate the resolved target/scenario pairs, not the preset name or the number of
// measurements. Repetitions and additional GPUs must not mask a missing scenario.
fn covers(
    catalog: &Catalog,
    scope: Option<&str>,
    included: impl Fn(&Target) -> bool,
    pairs: &HashSet<(&str, &str)>,
) -> bool {
    !pairs.is_empty()
        && catalog
            .targets
            .iter()
            .filter(|t| included(t))
            .all(|target| {
                catalog.scenarios.iter().all(|scene| {
                    scene.application_id.as_deref() != scope
                        || !scene.supports(target)
                        || pairs.contains(&(target.id.as_str(), scene.id.as_str()))
                })
            })
}

pub(super) fn covers_selection(catalog: &Catalog, options: &Options, work: &[Pair<'_>]) -> bool {
    let targets = options.target.as_deref().unwrap_or("all");
    let scope = work
        .first()
        .and_then(|p| p.scenario.application_id.as_deref());
    let pairs = work
        .iter()
        .map(|p| (p.target.id.as_str(), p.scenario.id.as_str()))
        .collect();
    covers(
        catalog,
        scope,
        |target| {
            selected(targets, &target.id)
                && (options.fps_method != FpsMethod::Custom || target.frame_report_source.is_some())
        },
        &pairs,
    )
}

pub(super) fn covers_plan(catalog: &Catalog, plan: &Plan) -> bool {
    let mut targets = HashSet::new();
    let mut pairs = HashSet::new();
    for slot in &plan.slots {
        let (Some(target), Some(scene)) =
            (slot.target["id"].as_str(), slot.scenario["id"].as_str())
        else {
            return false;
        };
        targets.insert(target);
        pairs.insert((target, scene));
    }
    covers(
        catalog,
        plan.application_id(),
        |t| targets.contains(t.id.as_str()),
        &pairs,
    )
}

#[cfg(test)]
mod tests {
    use crate::{catalog::require_all_scenarios, engine::Scratch, new_id, Result};
    use std::fs;

    #[test]
    fn scenario_policy_is_optional_and_strict() -> Result<()> {
        let scratch = Scratch::new(new_id()?)?;
        let path = scratch.dir.join("scenario-policy.json");
        assert!(!require_all_scenarios(&scratch.dir)?);
        for flag in [true, false] {
            fs::write(&path, format!("\u{feff}{{\"requireAllScenarios\":{flag}}}"))?;
            assert_eq!(require_all_scenarios(&scratch.dir)?, flag);
        }
        for bad in [
            "{}",
            "null",
            "[false]",
            r#"{"requireAllScenarios":true,"requireAllScenarios":false}"#,
            "bad",
            r#"{"requireAllScenarios":"true"}"#,
            r#"{"requireAllScenarios":false,"typo":1}"#,
        ] {
            fs::write(&path, bad)?;
            assert!(require_all_scenarios(&scratch.dir).is_err());
        }
        Ok(())
    }
}
