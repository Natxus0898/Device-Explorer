use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use crate::models::{TaskProgressEvent, TaskStatus};

#[derive(Clone, Default)]
pub struct TaskManager {
    tasks: Arc<Mutex<HashMap<String, CancellationToken>>>,
    searches: Arc<Mutex<HashMap<String, CancellationToken>>>,
}

impl TaskManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn register_task(&self, task_id: &str) -> CancellationToken {
        let token = CancellationToken::new();
        let mut guard = self.tasks.lock().await;
        guard.insert(task_id.to_string(), token.clone());
        token
    }

    pub async fn finish_task(&self, task_id: &str) {
        let mut guard = self.tasks.lock().await;
        guard.remove(task_id);
    }

    pub async fn cancel_task(&self, task_id: &str) -> bool {
        let guard = self.tasks.lock().await;
        if let Some(token) = guard.get(task_id) {
            token.cancel();
            return true;
        }
        false
    }

    pub async fn register_search(&self, search_id: &str) -> CancellationToken {
        let token = CancellationToken::new();
        let mut guard = self.searches.lock().await;
        guard.insert(search_id.to_string(), token.clone());
        token
    }

    pub async fn finish_search(&self, search_id: &str) {
        let mut guard = self.searches.lock().await;
        guard.remove(search_id);
    }

    pub async fn cancel_search(&self, search_id: &str) -> bool {
        let guard = self.searches.lock().await;
        if let Some(token) = guard.get(search_id) {
            token.cancel();
            return true;
        }
        false
    }
}

/// Helper for throttled `task-progress` event emission with rolling speed & ETA.
pub struct ProgressReporter {
    app: AppHandle,
    task_id: String,
    label: String,
    started_at: Instant,
    last_emit: Instant,
    min_interval: Duration,
    pub bytes_total: u64,
    pub bytes_done: u64,
    pub items_total: u64,
    pub items_done: u64,
    pub current_item: String,
}

impl ProgressReporter {
    pub fn new(
        app: AppHandle,
        task_id: String,
        label: String,
        bytes_total: u64,
        items_total: u64,
    ) -> Self {
        let now = Instant::now();
        Self {
            app,
            task_id,
            label,
            started_at: now,
            last_emit: now - Duration::from_secs(1),
            min_interval: Duration::from_millis(80),
            bytes_total,
            bytes_done: 0,
            items_total,
            items_done: 0,
            current_item: String::new(),
        }
    }

    pub fn emit_running(&mut self, force: bool) {
        let now = Instant::now();
        if !force && now.duration_since(self.last_emit) < self.min_interval {
            return;
        }
        self.last_emit = now;
        let elapsed = now.duration_since(self.started_at).as_secs_f64().max(0.001);
        let speed_bps = self.bytes_done as f64 / elapsed;
        let eta_seconds = if self.bytes_total > self.bytes_done && speed_bps > 1.0 {
            Some((self.bytes_total - self.bytes_done) as f64 / speed_bps)
        } else {
            None
        };

        let event = TaskProgressEvent {
            task_id: self.task_id.clone(),
            label: self.label.clone(),
            status: TaskStatus::Running,
            bytes_done: self.bytes_done,
            bytes_total: self.bytes_total,
            items_done: self.items_done,
            items_total: self.items_total,
            current_item: self.current_item.clone(),
            speed_bps,
            eta_seconds,
            error: None,
        };
        let _ = self.app.emit("task-progress", event);
    }

    pub fn emit_completed(&self) {
        let elapsed = self.started_at.elapsed().as_secs_f64().max(0.001);
        let speed_bps = self.bytes_done as f64 / elapsed;
        let event = TaskProgressEvent {
            task_id: self.task_id.clone(),
            label: self.label.clone(),
            status: TaskStatus::Completed,
            bytes_done: self.bytes_total.max(self.bytes_done),
            bytes_total: self.bytes_total.max(self.bytes_done),
            items_done: self.items_total.max(self.items_done),
            items_total: self.items_total.max(self.items_done),
            current_item: self.current_item.clone(),
            speed_bps,
            eta_seconds: Some(0.0),
            error: None,
        };
        let _ = self.app.emit("task-progress", event);
    }

    pub fn emit_cancelled(&self) {
        let event = TaskProgressEvent {
            task_id: self.task_id.clone(),
            label: self.label.clone(),
            status: TaskStatus::Cancelled,
            bytes_done: self.bytes_done,
            bytes_total: self.bytes_total,
            items_done: self.items_done,
            items_total: self.items_total,
            current_item: self.current_item.clone(),
            speed_bps: 0.0,
            eta_seconds: None,
            error: Some("Cancelled".to_string()),
        };
        let _ = self.app.emit("task-progress", event);
    }

    pub fn emit_error(&self, err: impl Into<String>) {
        let event = TaskProgressEvent {
            task_id: self.task_id.clone(),
            label: self.label.clone(),
            status: TaskStatus::Error,
            bytes_done: self.bytes_done,
            bytes_total: self.bytes_total,
            items_done: self.items_done,
            items_total: self.items_total,
            current_item: self.current_item.clone(),
            speed_bps: 0.0,
            eta_seconds: None,
            error: Some(err.into()),
        };
        let _ = self.app.emit("task-progress", event);
    }
}
