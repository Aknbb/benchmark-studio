use crate::{package, Cli, Result};
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const UPDATE_INTERVAL: Duration = Duration::from_millis(300);
const CANCEL_INTERVAL: Duration = Duration::from_millis(50);

#[derive(Debug)]
pub(crate) struct Cancelled;

impl std::fmt::Display for Cancelled {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Benchmark preparation was cancelled.")
    }
}

impl std::error::Error for Cancelled {}

struct Stage {
    name: &'static str,
    scope: Option<String>,
    completed: usize,
    total: Option<usize>,
    emitted: usize,
}

#[derive(Default)]
pub(crate) struct Preparation {
    events: bool,
    signal: Option<PathBuf>,
    stage: Option<Stage>,
    last_event: Option<Instant>,
    last_cancel_check: Option<Instant>,
}

impl Preparation {
    pub(crate) fn new(cli: &Cli) -> Self {
        Self {
            events: cli.ui_events && cli.mode != "open",
            signal: cli.signal.clone(),
            ..Self::default()
        }
    }

    pub(crate) fn check_now(&mut self) -> Result<()> {
        if let Some(signal) = &self.signal {
            self.last_cancel_check = Some(Instant::now());
            if signal.is_file() {
                return Err(Cancelled.into());
            }
        }
        Ok(())
    }

    pub(crate) fn check(&mut self) -> Result<()> {
        if self.signal.is_some()
            && self
                .last_cancel_check
                .is_none_or(|previous| previous.elapsed() >= CANCEL_INTERVAL)
        {
            return self.check_now();
        }
        Ok(())
    }

    pub(crate) fn start(
        &mut self,
        name: &'static str,
        scope: Option<&str>,
        total: Option<usize>,
    ) -> Result<()> {
        self.check_now()?;
        if self.events {
            self.finish()?;
            self.stage = Some(Stage {
                name,
                scope: scope.map(str::to_owned),
                completed: 0,
                total,
                emitted: 0,
            });
            self.emit(None);
        }
        Ok(())
    }

    pub(crate) fn advance(&mut self) -> Result<()> {
        self.check()?;
        if let Some(stage) = &mut self.stage {
            stage.completed += 1;
            if self.update_due() {
                self.emit(None);
            }
        }
        Ok(())
    }

    pub(crate) fn finish(&mut self) -> Result<()> {
        self.check_now()?;
        if self
            .stage
            .as_ref()
            .is_some_and(|stage| stage.completed != stage.emitted)
        {
            self.emit(None);
        }
        self.stage = None;
        Ok(())
    }

    pub(crate) fn hash(&mut self, file: &Path) -> Result<String> {
        package::file_digest_with(file, |bytes, total| {
            self.check()?;
            if self.stage.is_some() && self.update_due() {
                self.emit(Some((bytes, total)));
            }
            Ok(())
        })
    }

    fn update_due(&self) -> bool {
        self.last_event
            .is_none_or(|last| last.elapsed() >= UPDATE_INTERVAL)
    }

    fn emit(&mut self, bytes: Option<(u64, u64)>) {
        if let Some(stage) = &mut self.stage {
            let event = json!({
                "type":"preparation", "stage":stage.name, "scope":stage.scope,
                "completed":stage.completed, "total":stage.total,
                "bytesRead":bytes.map(|(read, _)| read), "totalBytes":bytes.map(|(_, total)| total)
            });
            println!("EVENT {event}");
            stage.emitted = stage.completed;
            self.last_event = Some(Instant::now());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counted_stages_reset_and_flush_their_completed_work() -> Result<()> {
        let mut prep = Preparation {
            events: true,
            ..Preparation::default()
        };
        prep.start("asset_inventory", None, None)?;
        prep.advance()?;
        prep.start("application_files", Some("sample-web"), Some(2))?;
        let stage = prep.stage.as_ref().unwrap();
        assert_eq!(stage.scope.as_deref(), Some("sample-web"));
        assert_eq!(stage.completed, 0);
        assert_eq!(stage.total, Some(2));
        prep.advance()?;
        prep.advance()?;
        assert_eq!(prep.stage.as_ref().unwrap().completed, 2);
        prep.finish()?;
        assert!(prep.stage.is_none());
        Ok(())
    }

    #[test]
    fn digest_is_preserved_and_a_hash_honors_cancellation() -> Result<()> {
        let root = std::env::temp_dir().join(format!("studio-preparation-{}", crate::new_id()?));
        std::fs::create_dir(&root)?;
        let file = root.join("asset");
        let signal = root.join("cancel");
        let result = (|| -> Result<()> {
            std::fs::write(&file, vec![42; 150_000])?;
            let mut prep = Preparation {
                signal: Some(signal.clone()),
                ..Preparation::default()
            };
            assert_eq!(prep.hash(&file)?, package::file_digest(&file)?);
            std::fs::write(&signal, [])?;
            prep.last_cancel_check = None;
            assert!(prep.hash(&file).unwrap_err().is::<Cancelled>());
            Ok(())
        })();
        let _ = std::fs::remove_file(file);
        let _ = std::fs::remove_file(signal);
        let _ = std::fs::remove_dir(root);
        result
    }
}
