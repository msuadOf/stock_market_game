//! Per-actor receipts. The session ID is freshly minted at actor creation.
use engine::session::{replacement::CommitReceipt, OpaqueSubjectId};
use libos::{clock::Instant, native_async::now};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use uuid::Uuid;

const RETENTION: Duration = Duration::from_secs(300);
const MARKET_LIMIT: usize = 256;
const SUBJECT_LIMIT: usize = 32;

#[derive(Clone, Debug)]
pub enum Outcome {
    Committed(CommitReceipt),
    Rejected,
}

#[derive(Clone, Debug, Default)]
pub struct Completion(Arc<OnceLock<(Instant, Outcome)>>);

impl Completion {
    pub fn finish(&self, outcome: Outcome) {
        self.0
            .set((now(), outcome))
            .expect("single actor completion");
    }
    pub fn outcome(&self) -> Option<&Outcome> {
        self.0.get().map(|(_, outcome)| outcome)
    }
}

#[derive(Clone)]
pub struct Entry {
    pub digest: String,
    pub completion: Completion,
}

#[derive(Default)]
pub struct Operations {
    entries: Mutex<BTreeMap<(OpaqueSubjectId, Uuid), Entry>>,
    // Count authenticated GETs, including misses. The limiter allocates no per-query state.
    query_window: Mutex<Option<(Instant, u16)>>,
}

pub enum Admission {
    New(Completion),
    Existing(Entry),
    Conflict,
    Full,
}

impl Operations {
    pub fn reserve(&self, subject: OpaqueSubjectId, id: Uuid, digest: String) -> Admission {
        let mut entries = self.entries.lock().unwrap();
        let at = now();
        entries.retain(|_, entry| live(entry, at));
        let key = (subject, id);
        if let Some(entry) = entries.get(&key) {
            return if entry.digest == digest {
                Admission::Existing(entry.clone())
            } else {
                Admission::Conflict
            };
        }
        if entries.len() >= MARKET_LIMIT
            || entries.keys().filter(|(owner, _)| owner == &key.0).count() >= SUBJECT_LIMIT
        {
            return Admission::Full;
        }
        let completion = Completion::default();
        entries.insert(
            key,
            Entry {
                digest,
                completion: completion.clone(),
            },
        );
        Admission::New(completion)
    }

    pub fn allow_query(&self) -> bool {
        let at = now();
        let mut window = self.query_window.lock().unwrap();
        let (start, count) = window.get_or_insert((at, 0));
        if at.saturating_duration_since(*start) >= Duration::from_secs(1) {
            *start = at;
            *count = 0;
        }
        if *count >= 128 {
            return false;
        }
        *count += 1;
        true
    }

    pub fn get(&self, subject: OpaqueSubjectId, id: Uuid) -> Option<Entry> {
        self.entries
            .lock()
            .unwrap()
            .get(&(subject, id))
            .filter(|entry| live(entry, now()))
            .cloned()
    }
}

fn live(entry: &Entry, now: Instant) -> bool {
    entry
        .completion
        .0
        .get()
        .is_none_or(|(at, _)| now.saturating_duration_since(*at) < RETENTION)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn lookup_budget_reopens_after_window() {
        let operations = Operations::default();
        for _ in 0..128 {
            assert!(operations.allow_query());
        }
        assert!(!operations.allow_query());
        tokio::time::advance(Duration::from_secs(1)).await;
        assert!(operations.allow_query());
    }

    #[test]
    fn pending_is_private_and_reserved_until_completion_or_expiry() {
        let operations = Operations::default();
        let a = OpaqueSubjectId::new("a".into()).unwrap();
        let b = OpaqueSubjectId::new("b".into()).unwrap();
        let id = Uuid::new_v4();
        let Admission::New(first) = operations.reserve(a.clone(), id, "one".into()) else {
            panic!()
        };
        assert!(operations.get(b.clone(), id).is_none());
        assert!(matches!(
            operations.reserve(b.clone(), id, "two".into()),
            Admission::New(_)
        ));
        assert!(matches!(
            operations.reserve(a.clone(), id, "two".into()),
            Admission::Conflict
        ));
        assert!(matches!(
            operations.reserve(a.clone(), id, "one".into()),
            Admission::Existing(_)
        ));
        for _ in 1..SUBJECT_LIMIT {
            assert!(matches!(
                operations.reserve(a.clone(), Uuid::new_v4(), "new".into()),
                Admission::New(_)
            ));
        }
        assert!(matches!(
            operations.reserve(a.clone(), Uuid::new_v4(), "full".into()),
            Admission::Full
        ));
        first.0.set((now() - RETENTION, Outcome::Rejected)).unwrap();
        assert!(operations.get(a.clone(), id).is_none());
        assert!(matches!(
            operations.reserve(a, Uuid::new_v4(), "free".into()),
            Admission::New(_)
        ));
        assert!(operations
            .get(b, id)
            .unwrap()
            .completion
            .outcome()
            .is_none());
    }
}
