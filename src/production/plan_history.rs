//! Only a contiguous run of planning-rule edits is reversible. Use the
//! original 1-based event revision as a stable identity. Every other command
//! creates a hard boundary, including actuals, releases, receipts and issues.
use super::*;

struct Entry {
    target: usize,
    rules: Option<Rules>,
    issued: Option<(String, Vec<ScheduleRow>)>,
}
#[derive(Default)]
pub(super) struct History {
    undo: Vec<Entry>,
    redo: Vec<Entry>,
}

impl History {
    pub(super) fn apply(
        &mut self,
        state: &mut State,
        revision: usize,
        event: Command,
    ) -> Result<()> {
        match event {
            Command::UndoPlan { target } => {
                Self::reverse(state, target, &mut self.undo, &mut self.redo)
            }
            Command::RedoPlan { target } => {
                Self::reverse(state, target, &mut self.redo, &mut self.undo)
            }
            Command::Rules { .. } => {
                self.redo.clear();
                // These are the only two fields changed by a rules update.
                self.undo.push(Entry {
                    target: revision,
                    rules: state.rules.clone(),
                    issued: state.issued.clone(),
                });
                state.apply(event)
            }
            _ => {
                self.undo.clear();
                self.redo.clear();
                state.apply(event)
            }
        }
    }
    fn reverse(
        state: &mut State,
        target: usize,
        from: &mut Vec<Entry>,
        to: &mut Vec<Entry>,
    ) -> Result<()> {
        check(
            from.last().is_some_and(|head| head.target == target),
            "直前の計画変更だけが対象です。最新の計画を確認してください",
        )?;
        let mut entry = from.pop().unwrap();
        std::mem::swap(&mut state.rules, &mut entry.rules);
        std::mem::swap(&mut state.issued, &mut entry.issued);
        to.push(entry);
        Ok(())
    }
    pub(super) fn summary(&self) -> Value {
        json!({"undo":self.undo.last().map(|e|e.target),"redo":self.redo.last().map(|e|e.target),
          "undo_count":self.undo.len(),"redo_count":self.redo.len()})
    }
}
