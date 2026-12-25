//! SQLite transcript store: Projects, Tasks, Messages, and the per-(task, agent) runtime
//! state that makes agent switching work: the transcript cursor, the runtime session ID,
//! and the config values the user picked.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    pub created_at: String,
}

pub fn harness_session_key(agent: &str) -> String {
    format!("{agent}:harness-v2")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Task {
    pub id: String,
    pub project_id: Option<String>,
    pub title: String,
    pub created_at: String,
    /// Last time a Message was added or finished; what the app sorts Tasks by.
    pub updated_at: String,
    /// Messages in the Chat. Zero means a chat that has not started (a draft).
    pub message_count: i64,
    /// Pinned chats stay above the others in task lists.
    pub pinned: bool,
    /// Agent that produced the latest message; used to filter task lists.
    pub agent: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Part {
    Text {
        text: String,
        #[serde(rename = "_meta", default, skip_serializing_if = "Option::is_none")]
        meta: Option<serde_json::Map<String, serde_json::Value>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message_id: Option<String>,
    },
    Thought {
        text: String,
        #[serde(rename = "_meta", default, skip_serializing_if = "Option::is_none")]
        meta: Option<serde_json::Map<String, serde_json::Value>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message_id: Option<String>,
    },
    ToolCall {
        id: String,
        title: String,
        kind: String,
        status: String,
        /// Derived from the text content blocks (and `diff <path>` for diffs); what the
        /// renderer shows today.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output: Option<String>,
        /// ACP `ToolCallContent[]` verbatim; an update that carries content replaces it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        content: Option<Vec<Value>>,
        /// ACP `ToolCallLocation[]` verbatim.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        locations: Option<Vec<Value>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        raw_input: Option<Value>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        raw_output: Option<Value>,
        #[serde(rename = "_meta", default, skip_serializing_if = "Option::is_none")]
        meta: Option<serde_json::Map<String, serde_json::Value>>,
    },
    Error {
        message: String,
    },
    /// Any other ACP session update or extension notification received during a reply,
    /// verbatim: `kind` is the `sessionUpdate` discriminator (or the extension method
    /// name), `data` the update object (docs/core-protocol.md, "Fidelity rule").
    Event {
        kind: String,
        data: Value,
    },
    /// An image attached to a user Message, base64-encoded.
    Image {
        mime_type: String,
        data: String,
    },
    /// A file or folder attached to a user Message, by path.
    File {
        path: String,
        name: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub id: String,
    pub task_id: String,
    pub role: String,
    pub agent: Option<String>,
    pub parts: Vec<Part>,
    pub created_at: String,
    pub status: String,
    /// Wall-clock time spent producing an assistant response. Null for user and legacy messages.
    pub duration_ms: Option<i64>,
    /// ACP stop reason of a finished assistant reply (end_turn, max_tokens, …).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<String>,
    /// ACP `PromptResponse.usage` verbatim, when the agent reported it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Value>,
}

pub struct SessionCheckpoint<'a> {
    pub key: &'a str,
    pub id: &'a str,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ImportedMessage {
    pub role: String,
    pub text: String,
    pub created_at: String,
}

pub struct MessageCompletion<'a> {
    pub status: &'a str,
    pub duration_ms: i64,
    pub stop_reason: Option<&'a str>,
    pub usage: Option<&'a Value>,
    pub checkpoint: Option<SessionCheckpoint<'a>>,
}

/// An ACP session update (or extension notification) that arrived while no reply was
/// streaming for the (task, agent) pair, kept verbatim like an `Event` Part.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentEvent {
    pub id: String,
    pub task_id: String,
    pub agent: String,
    pub kind: String,
    pub data: Value,
    pub created_at: String,
}

pub fn new_id() -> String {
    ulid::Ulid::new().to_string()
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id),
    title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    role TEXT NOT NULL, agent TEXT, parts TEXT NOT NULL, status TEXT NOT NULL,
    created_at TEXT NOT NULL, duration_ms INTEGER, stop_reason TEXT, usage TEXT);
CREATE INDEX IF NOT EXISTS messages_task ON messages(task_id);
CREATE TABLE IF NOT EXISTS queued_messages (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    agent TEXT NOT NULL, parts TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS queued_messages_task ON queued_messages(task_id);
CREATE TABLE IF NOT EXISTS message_versions (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    user_message_id TEXT NOT NULL, role TEXT NOT NULL, agent TEXT, parts TEXT NOT NULL,
    status TEXT NOT NULL, created_at TEXT NOT NULL, duration_ms INTEGER, stop_reason TEXT,
    usage TEXT, archived_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS message_versions_task ON message_versions(task_id);
CREATE INDEX IF NOT EXISTS message_versions_user ON message_versions(user_message_id);
CREATE TABLE IF NOT EXISTS handoff_receipts (
    task_id TEXT NOT NULL, request_id TEXT NOT NULL, user_message_id TEXT NOT NULL,
    assistant_message_id TEXT NOT NULL, PRIMARY KEY (task_id, request_id));
CREATE TABLE IF NOT EXISTS agent_events (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), agent TEXT NOT NULL,
    kind TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS agent_events_task ON agent_events(task_id);
CREATE TABLE IF NOT EXISTS agent_cursors (
    task_id TEXT NOT NULL, agent TEXT NOT NULL, last_seen_message_index INTEGER NOT NULL,
    PRIMARY KEY (task_id, agent));
CREATE TABLE IF NOT EXISTS agent_sessions (
    task_id TEXT NOT NULL, agent TEXT NOT NULL, session_id TEXT NOT NULL,
    PRIMARY KEY (task_id, agent));
CREATE TABLE IF NOT EXISTS agent_config (
    task_id TEXT NOT NULL, agent TEXT NOT NULL, config_id TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (task_id, agent, config_id));
";

#[derive(Serialize)]
pub struct HandoffMessage {
    id: String,
    role: String,
    text: String,
    agent: Option<String>,
    status: String,
}

#[derive(Deserialize)]
pub struct HandoffSend {
    pub request_id: String,
    pub last_message_id: String,
}

pub struct TurnMessages {
    pub user_message_id: String,
    pub assistant_message_id: String,
    pub is_new: bool,
}

#[derive(Serialize)]
pub struct QueuedMessage {
    pub id: String,
    pub text: String,
    pub attachment_count: usize,
    pub paused: bool,
}

pub struct Store {
    conn: Mutex<Connection>,
}

fn new_message(
    task_id: &str,
    role: &str,
    agent: Option<&str>,
    parts: &[Part],
    status: &str,
) -> Message {
    Message {
        id: new_id(),
        task_id: task_id.to_string(),
        role: role.to_string(),
        agent: agent.map(str::to_string),
        parts: parts.to_vec(),
        created_at: now(),
        status: status.to_string(),
        duration_ms: None,
        stop_reason: None,
        usage: None,
    }
}

fn persist_message(
    connection: &Connection,
    message: &Message,
    parts: &str,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO messages (id, task_id, role, agent, parts, status, created_at, duration_ms) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            message.id,
            message.task_id,
            message.role,
            message.agent,
            parts,
            message.status,
            message.created_at,
            message.duration_ms
        ],
    )?;
    connection.execute(
        "UPDATE tasks SET updated_at = ?1 WHERE id = ?2",
        params![message.created_at, message.task_id],
    )?;
    Ok(())
}

/// Bring a database created by an earlier core up to the current schema.
fn migrate(conn: &Connection) -> Result<()> {
    let has_updated_at = conn
        .prepare("PRAGMA table_info(tasks)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == "updated_at");
    if !has_updated_at {
        conn.execute_batch(
            "ALTER TABLE tasks ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
             UPDATE tasks SET updated_at = created_at WHERE updated_at = '';",
        )?;
    }

    let project_id_is_required = conn
        .prepare("PRAGMA table_info(tasks)")?
        .query_map([], |r| Ok((r.get::<_, String>(1)?, r.get::<_, i64>(3)?)))?
        .filter_map(Result::ok)
        .any(|(name, not_null)| name == "project_id" && not_null != 0);
    if project_id_is_required {
        // SQLite cannot remove a NOT NULL constraint in place. Foreign keys are disabled
        // only for the table rebuild; the replacement keeps the same parent relationship.
        conn.execute_batch(
            "PRAGMA foreign_keys=OFF;
             BEGIN IMMEDIATE;
             CREATE TABLE tasks_new (
                 id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id),
                 title TEXT NOT NULL, created_at TEXT NOT NULL,
                 updated_at TEXT NOT NULL DEFAULT '');
             INSERT INTO tasks_new (id, project_id, title, created_at, updated_at)
                 SELECT id, project_id, title, created_at, updated_at FROM tasks;
             DROP TABLE tasks;
             ALTER TABLE tasks_new RENAME TO tasks;
             COMMIT;
             PRAGMA foreign_keys=ON;",
        )?;
    }

    let task_columns: Vec<String> = conn
        .prepare("PRAGMA table_info(tasks)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .collect();
    if !task_columns.iter().any(|name| name == "pinned") {
        conn.execute_batch("ALTER TABLE tasks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;")?;
    }

    let has_duration_ms = conn
        .prepare("PRAGMA table_info(messages)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == "duration_ms");
    if !has_duration_ms {
        conn.execute_batch("ALTER TABLE messages ADD COLUMN duration_ms INTEGER;")?;
    }

    let message_columns: Vec<String> = conn
        .prepare("PRAGMA table_info(messages)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .collect();
    if !message_columns.iter().any(|name| name == "stop_reason") {
        conn.execute_batch("ALTER TABLE messages ADD COLUMN stop_reason TEXT;")?;
    }
    if !message_columns.iter().any(|name| name == "usage") {
        conn.execute_batch("ALTER TABLE messages ADD COLUMN usage TEXT;")?;
    }
    Ok(())
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path).with_context(|| format!("open {}", path.display()))?;
        Self::init(conn)
    }

    #[cfg(test)]
    pub fn in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")?;
        conn.execute_batch(SCHEMA)?;
        migrate(&conn)?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.reap_streaming()?;
        // Prompts that never reached the agent can be recovered without sending them at startup.
        store.with(|c| {
            c.execute("UPDATE queued_messages SET paused = 1 WHERE paused = 0", [])
        })?;
        store.purge_empty_tasks()?;
        Ok(store)
    }

    fn with<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        Ok(f(&conn)?)
    }

    /// A Message still `streaming` when core starts belonged to a previous process; nothing
    /// will ever finish it, so mark it cancelled rather than leave it live forever.
    pub fn reap_streaming(&self) -> Result<usize> {
        self.with(|c| {
            c.execute(
                "UPDATE messages SET status = 'cancelled' WHERE status = 'streaming'",
                [],
            )
        })
    }

    const EMPTY_TASKS: &'static str =
        "SELECT id FROM tasks WHERE id NOT IN (SELECT task_id FROM messages)
         AND id NOT IN (SELECT task_id FROM queued_messages)";

    pub fn empty_task_ids(&self) -> Result<Vec<String>> {
        self.with(|c| {
            let mut query = c.prepare(Self::EMPTY_TASKS)?;
            let ids = query.query_map([], |row| row.get(0))?;
            Ok(ids.collect::<rusqlite::Result<Vec<String>>>()?)
        })
    }

    /// Tasks that never got a message belong to a previous run's unsent new chat; drop
    /// them (and their agent state) so they do not pile up.
    pub fn purge_empty_tasks(&self) -> Result<usize> {
        self.with(|c| {
            const EMPTY: &str = Store::EMPTY_TASKS;
            for table in [
                "agent_cursors",
                "agent_sessions",
                "agent_config",
                "agent_events",
            ] {
                c.execute(
                    &format!("DELETE FROM {table} WHERE task_id IN ({EMPTY})"),
                    [],
                )?;
            }
            c.execute(&format!("DELETE FROM tasks WHERE id IN ({EMPTY})"), [])
        })
    }

    pub fn list_projects(&self) -> Result<Vec<Project>> {
        self.with(|c| {
            c.prepare("SELECT id, name, path, created_at FROM projects ORDER BY rowid")?
                .query_map([], |r| {
                    Ok(Project {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        path: r.get(2)?,
                        created_at: r.get(3)?,
                    })
                })?
                .collect()
        })
    }

    pub fn create_project(&self, name: &str, path: &str) -> Result<Project> {
        let p = Project {
            id: new_id(),
            name: name.to_string(),
            path: path.to_string(),
            created_at: now(),
        };
        self.with(|c| {
            c.execute(
                "INSERT INTO projects (id, name, path, created_at) VALUES (?1, ?2, ?3, ?4)",
                params![p.id, p.name, p.path, p.created_at],
            )
        })?;
        Ok(p)
    }

    pub fn get_project(&self, id: &str) -> Result<Option<Project>> {
        self.with(|c| {
            c.query_row(
                "SELECT id, name, path, created_at FROM projects WHERE id = ?1",
                [id],
                |r| {
                    Ok(Project {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        path: r.get(2)?,
                        created_at: r.get(3)?,
                    })
                },
            )
            .optional()
        })
    }

    /// Rename a Project without changing its folder path.
    pub fn rename_project(&self, id: &str, name: &str) -> Result<Option<Project>> {
        self.with(|c| {
            c.execute(
                "UPDATE projects SET name = ?1 WHERE id = ?2",
                params![name, id],
            )
        })?;
        self.get_project(id)
    }

    /// Update the editable Project fields; None if it does not exist.
    pub fn update_project(&self, id: &str, name: &str, path: &str) -> Result<Option<Project>> {
        self.with(|c| {
            c.execute(
                "UPDATE projects SET name = ?1, path = ?2 WHERE id = ?3",
                params![name, path, id],
            )
        })?;
        self.get_project(id)
    }

    /// Delete a Project, all of its Tasks and Chats, and their agent state.
    pub fn delete_project(&self, id: &str) -> Result<bool> {
        self.with(|c| {
            const TASKS: &str = "SELECT id FROM tasks WHERE project_id = ?1";
            for table in [
                "agent_cursors",
                "agent_sessions",
                "agent_config",
                "agent_events",
                "handoff_receipts",
                "queued_messages",
                "message_versions",
                "messages",
            ] {
                c.execute(
                    &format!("DELETE FROM {table} WHERE task_id IN ({TASKS})"),
                    [id],
                )?;
            }
            c.execute("DELETE FROM tasks WHERE project_id = ?1", [id])?;
            Ok(c.execute("DELETE FROM projects WHERE id = ?1", [id])? > 0)
        })
    }

    /// Tasks of a Project (or projectless Tasks), most recently updated first.
    pub fn list_tasks(&self, project_id: Option<&str>) -> Result<Vec<Task>> {
        self.with(|c| {
            c.prepare(
                "SELECT id, project_id, title, created_at, updated_at, \
                 (SELECT COUNT(*) FROM messages m WHERE m.task_id = t.id), COALESCE(pinned, 0), \
                 (SELECT m.agent FROM messages m WHERE m.task_id = t.id AND m.agent IS NOT NULL ORDER BY m.rowid DESC LIMIT 1) \
                 FROM tasks t WHERE project_id = ?1 OR (project_id IS NULL AND ?1 IS NULL) \
                 ORDER BY pinned DESC, updated_at DESC, rowid DESC",
            )?
            .query_map([project_id], |r| {
                Ok(Task {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    title: r.get(2)?,
                    created_at: r.get(3)?,
                    updated_at: r.get(4)?,
                    message_count: r.get(5)?,
                    pinned: r.get::<_, i64>(6)? != 0,
                    agent: r.get(7)?,
                })
            })?
            .collect()
        })
    }

    pub fn create_task(&self, project_id: Option<&str>, title: &str) -> Result<Task> {
        let created_at = now();
        let t = Task {
            id: new_id(),
            project_id: project_id.map(str::to_string),
            title: title.to_string(),
            updated_at: created_at.clone(),
            created_at,
            message_count: 0,
            pinned: false,
            agent: None,
        };
        self.with(|c| {
            c.execute(
                "INSERT INTO tasks (id, project_id, title, created_at, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![t.id, t.project_id, t.title, t.created_at, t.updated_at],
            )
        })?;
        Ok(t)
    }

    pub fn get_task(&self, id: &str) -> Result<Option<Task>> {
        self.with(|c| {
            c.query_row(
                "SELECT id, project_id, title, created_at, updated_at, \
                 (SELECT COUNT(*) FROM messages m WHERE m.task_id = t.id), COALESCE(pinned, 0), \
                 (SELECT m.agent FROM messages m WHERE m.task_id = t.id AND m.agent IS NOT NULL ORDER BY m.rowid DESC LIMIT 1) \
                 FROM tasks t WHERE id = ?1",
                [id],
                |r| {
                    Ok(Task {
                        id: r.get(0)?,
                        project_id: r.get(1)?,
                        title: r.get(2)?,
                        created_at: r.get(3)?,
                        updated_at: r.get(4)?,
                        message_count: r.get(5)?,
                        pinned: r.get::<_, i64>(6)? != 0,
                        agent: r.get(7)?,
                    })
                },
            )
            .optional()
        })
    }

    /// An automatic title may only replace the title it was derived from.
    pub fn rename_task(
        &self,
        id: &str,
        title: &str,
        expected_title: Option<&str>,
    ) -> Result<Option<Task>> {
        self.with(|c| {
            c.execute(
                "UPDATE tasks SET title = ?1 WHERE id = ?2 AND (?3 IS NULL OR title = ?3)",
                params![title, id, expected_title],
            )
        })?;
        self.get_task(id)
    }

    pub fn set_task_pinned(&self, id: &str, pinned: bool) -> Result<Option<Task>> {
        self.with(|c| {
            c.execute(
                "UPDATE tasks SET pinned = ?1 WHERE id = ?2",
                params![pinned, id],
            )
        })?;
        self.get_task(id)
    }

    /// Delete a Task with its Chat and agent state; false if it did not exist.
    pub fn delete_task(&self, id: &str) -> Result<bool> {
        self.with(|c| {
            for table in [
                "agent_cursors",
                "agent_sessions",
                "agent_config",
                "agent_events",
                "handoff_receipts",
                "queued_messages",
                "message_versions",
                "messages",
            ] {
                c.execute(&format!("DELETE FROM {table} WHERE task_id = ?1"), [id])?;
            }
            Ok(c.execute("DELETE FROM tasks WHERE id = ?1", [id])? > 0)
        })
    }

    /// Full transcript of a Task in insertion order.
    pub fn list_messages(&self, task_id: &str) -> Result<Vec<Message>> {
        self.with(|c| {
            c.prepare(
                "SELECT id, task_id, role, agent, parts, status, created_at, duration_ms, \
                 stop_reason, usage FROM messages WHERE task_id = ?1 ORDER BY rowid",
            )?
            .query_map([task_id], |r| {
                let parts: String = r.get(4)?;
                let usage: Option<String> = r.get(9)?;
                Ok(Message {
                    id: r.get(0)?,
                    task_id: r.get(1)?,
                    role: r.get(2)?,
                    agent: r.get(3)?,
                    parts: serde_json::from_str(&parts).unwrap_or_default(),
                    status: r.get(5)?,
                    created_at: r.get(6)?,
                    duration_ms: r.get(7)?,
                    stop_reason: r.get(8)?,
                    usage: usage.and_then(|u| serde_json::from_str(&u).ok()),
                })
            })?
            .collect()
        })
    }

    /// Older Claude replies could save the final text in the first slot as well
    /// as its actual streamed slot. Confirm that prefix against the SDK log.
    pub fn reconcile_claude_history(&self, task_id: &str, messages: &mut [Message]) -> Result<()> {
        let mut candidates = Vec::new();
        for (message_index, message) in messages.iter().enumerate() {
            if message.role != "assistant"
                || message.agent.as_deref() != Some("claude")
                || message.status != "done"
            {
                continue;
            }
            let mut by_source = HashMap::<&str, Vec<(usize, &str)>>::new();
            for (index, part) in message.parts.iter().enumerate() {
                if let Part::Text {
                    text,
                    message_id: Some(id),
                    ..
                } = part
                {
                    by_source.entry(id).or_default().push((index, text));
                }
            }
            for (id, parts) in by_source {
                if parts.len() > 1 && parts[0].1 == parts[parts.len() - 1].1 {
                    candidates.push((message_index, id, parts));
                }
            }
        }
        if candidates.is_empty() {
            return Ok(());
        }

        let source_ids: Vec<_> = candidates.iter().map(|(_, id, _)| *id).collect();
        let ids = serde_json::to_string(&source_ids)?;
        let canonical = self.with(|connection| {
            let mut statement = connection.prepare(
                "SELECT data FROM agent_events
                 WHERE task_id = ?1 AND agent = 'claude' AND kind = 'provider.raw'
                   AND CASE WHEN json_valid(data) THEN
                     json_extract(data, '$.data.type') = 'assistant'
                     AND json_extract(data, '$.data.parent_tool_use_id') IS NULL
                     AND json_extract(data, '$.data.message.id') IN (SELECT value FROM json_each(?2))
                   ELSE 0 END
                 ORDER BY rowid",
            )?;
            let mut rows = statement.query(params![task_id, ids])?;
            let mut messages = HashMap::<String, Vec<String>>::new();
            while let Some(row) = rows.next()? {
                let serialized: String = row.get(0)?;
                let Ok(raw) = serde_json::from_str::<Value>(&serialized) else {
                    continue;
                };
                let message = &raw["data"]["message"];
                let (Some(id), Some(blocks)) =
                    (message["id"].as_str(), message["content"].as_array())
                else {
                    continue;
                };
                messages.entry(id.to_owned()).or_default().extend(
                    blocks
                        .iter()
                        .filter(|block| block["type"] == "text")
                        .filter_map(|block| block["text"].as_str().map(str::to_owned)),
                );
            }
            Ok(messages)
        })?;

        let mut mirrors = Vec::new();
        for (message_index, id, parts) in candidates {
            if canonical.get(id).is_some_and(|recorded| {
                parts[1..]
                    .iter()
                    .map(|(_, text)| *text)
                    .eq(recorded.iter().map(String::as_str))
            }) {
                mirrors.push((message_index, parts[0].0));
            }
        }
        mirrors.sort_unstable();
        for (message_index, part_index) in mirrors.into_iter().rev() {
            messages[message_index].parts.remove(part_index);
        }
        Ok(())
    }

    /// The Web handoff consumes recent visible text, never the native tool event log.
    pub fn handoff_messages(
        &self,
        task_id: &str,
        max_parts: usize,
    ) -> Result<(Vec<HandoffMessage>, bool)> {
        self.with(|connection| {
            let mut statement = connection.prepare(
                "SELECT id, role, agent, status, (
                   SELECT substr(group_concat(substr(json_extract(part.value, '$.text'), 1, 64001), char(10)), 1, 64001)
                   FROM json_each(messages.parts) AS part WHERE json_extract(part.value, '$.type') = 'text'
                 )
                 FROM messages WHERE task_id = ?1 AND role IN ('user', 'assistant')
                 ORDER BY rowid DESC LIMIT ?2",
            )?;
            let rows = statement.query_map(params![task_id, (max_parts + 1) as i64], |row| {
                Ok(HandoffMessage {
                    id: row.get(0)?,
                    role: row.get(1)?,
                    agent: row.get(2)?,
                    status: row.get(3)?,
                    text: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
                })
            })?;
            let mut messages = Vec::new();
            let mut bytes_left = 160_000;
            let mut truncated = false;
            for row in rows {
                if messages.len() == max_parts || bytes_left == 0 {
                    truncated = true;
                    break;
                }
                let mut message = row?;
                let limit = bytes_left.min(64_000);
                if message.text.len() > limit {
                    let mut boundary = limit;
                    while !message.text.is_char_boundary(boundary) {
                        boundary -= 1;
                    }
                    message.text.truncate(boundary);
                    truncated = true;
                }
                bytes_left -= message.text.len();
                messages.push(message);
            }
            messages.reverse();
            Ok((messages, truncated))
        })
    }

    pub fn insert_message(
        &self,
        task_id: &str,
        role: &str,
        agent: Option<&str>,
        parts: &[Part],
        status: &str,
    ) -> Result<Message> {
        let message = new_message(task_id, role, agent, parts, status);
        let encoded = serde_json::to_string(parts)?;
        self.with(|connection| persist_message(connection, &message, &encoded))?;
        Ok(message)
    }

    /// Import a transcript from a local CLI session as completed Messages. The rows
    /// keep their original timestamps and are inserted in one transaction so a failed
    /// import never leaves a half-populated task behind.
    pub fn import_messages(
        &self,
        task_id: &str,
        agent: &str,
        messages: &[ImportedMessage],
    ) -> Result<usize> {
        let mut connection = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = connection.transaction()?;
        for imported in messages {
            let mut message = new_message(
                task_id,
                &imported.role,
                Some(agent),
                &[Part::Text {
                    text: imported.text.clone(),
                    meta: None,
                    message_id: None,
                }],
                "done",
            );
            message.created_at = imported.created_at.clone();
            let encoded = serde_json::to_string(&message.parts)?;
            persist_message(&tx, &message, &encoded)?;
        }
        tx.commit()?;
        Ok(messages.len())
    }

    pub fn active_tasks(&self) -> Result<Vec<String>> {
        self.with(|c| {
            c.prepare("SELECT DISTINCT task_id FROM messages WHERE status = 'streaming'")?
                .query_map([], |row| row.get(0))?
                .collect()
        })
    }

    pub fn pending_messages(&self, task_id: &str) -> Result<Vec<QueuedMessage>> {
        self.with(|c| {
            c.prepare(
                "SELECT id, COALESCE(json_extract(parts, '$[0].text'), ''),
                 json_array_length(parts) - (json_extract(parts, '$[0].type') = 'text'), paused
                 FROM queued_messages WHERE task_id = ?1 ORDER BY rowid",
            )?
            .query_map([task_id], |row| {
                Ok(QueuedMessage {
                    id: row.get(0)?,
                    text: row.get(1)?,
                    attachment_count: row.get(2)?,
                    paused: row.get(3)?,
                })
            })?
            .collect()
        })
    }

    pub fn queue_message(&self, task_id: &str, agent: &str, parts: &[Part]) -> Result<Option<String>> {
        let id = new_id();
        let parts = serde_json::to_string(parts)?;
        let inserted = self.with(|c| {
            c.execute(
                "INSERT INTO queued_messages (id, task_id, agent, parts)
                 SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM queued_messages WHERE task_id = ?2) < 5",
                params![id, task_id, agent, parts],
            )
        })?;
        Ok((inserted > 0).then_some(id))
    }

    pub fn recall_pending(&self, task_id: &str, id: &str) -> Result<Option<Vec<Part>>> {
        let c = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = c.unchecked_transaction()?;
        let parts: Option<String> = tx
            .query_row(
                "DELETE FROM queued_messages WHERE task_id = ?1 AND id = ?2 RETURNING parts",
                params![task_id, id],
                |row| row.get(0),
            )
            .optional()?;
        let decoded = parts.map(|parts| serde_json::from_str(&parts)).transpose()?;
        tx.commit()?;
        Ok(decoded)
    }

    pub fn pause_pending(&self, task_id: &str, id: &str) -> Result<()> {
        self.with(|c| {
            c.execute(
                "UPDATE queued_messages SET paused = 1 WHERE task_id = ?1 AND id = ?2",
                params![task_id, id],
            )
        })?;
        Ok(())
    }

    /// Move exactly one queued input to the transcript at dispatch time. Recalling it
    /// and claiming it are mutually exclusive, and pending prompts never enter context.
    pub fn claim_pending(
        &self,
        task_id: &str,
        agent: &str,
        id: &str,
    ) -> Result<Option<(Message, Message)>> {
        let c = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = c.unchecked_transaction()?;
        let parts: Option<String> = tx.query_row(
            "DELETE FROM queued_messages WHERE id = ?3 AND id = (
               SELECT id FROM queued_messages WHERE task_id = ?1 AND agent = ?2 AND paused = 0
               ORDER BY rowid LIMIT 1
             ) RETURNING parts",
            params![task_id, agent, id],
            |row| row.get(0),
        ).optional()?;
        let Some(parts) = parts else {
            return Ok(None);
        };
        let input: Vec<Part> = serde_json::from_str(&parts)?;
        let user = new_message(task_id, "user", Some(agent), &input, "done");
        let assistant = new_message(task_id, "assistant", Some(agent), &[], "streaming");
        persist_message(&tx, &user, &parts)?;
        persist_message(&tx, &assistant, "[]")?;
        tx.commit()?;
        Ok(Some((user, assistant)))
    }

    /// Commit both messages and any handoff receipt before scheduling work.
    /// A Web follow-up requires the same idle conversation tail checked by Electron.
    pub fn append_turn(
        &self,
        task_id: &str,
        agent: &str,
        parts: &[Part],
        handoff: Option<&HandoffSend>,
    ) -> Result<Option<TurnMessages>> {
        let user = new_message(task_id, "user", Some(agent), parts, "done");
        let assistant = new_message(task_id, "assistant", Some(agent), &[], "streaming");
        let user_parts = serde_json::to_string(parts)?;
        let messages = self.with(|connection| {
            let transaction = connection.unchecked_transaction()?;
            let has_scheduled_input = || transaction.query_row(
                "SELECT EXISTS (SELECT 1 FROM queued_messages WHERE task_id = ?1 AND paused = 0)",
                [task_id],
                |row| row.get::<_, bool>(0),
            );
            if let Some(handoff) = handoff {
                let existing = transaction
                    .query_row(
                        "SELECT user_message_id, assistant_message_id FROM handoff_receipts \
                         WHERE task_id = ?1 AND request_id = ?2",
                        params![task_id, &handoff.request_id],
                        |row| Ok(TurnMessages {
                            user_message_id: row.get(0)?,
                            assistant_message_id: row.get(1)?,
                            is_new: false,
                        }),
                    )
                    .optional()?;
                if let Some(existing) = existing {
                    return Ok(Some(existing));
                }
                let at_expected_tail = transaction
                    .query_row(
                        "SELECT id = ?2 AND status != 'streaming' FROM messages \
                         WHERE task_id = ?1 AND role IN ('user', 'assistant') \
                         ORDER BY rowid DESC LIMIT 1",
                        params![task_id, &handoff.last_message_id],
                        |row| row.get::<_, bool>(0),
                    )
                    .optional()?;
                if at_expected_tail != Some(true) || has_scheduled_input()? {
                    return Ok(None);
                }
            } else if has_scheduled_input()? {
                // A new submission can race the gap between a reply ending and its
                // worker claiming the next queued message.
                return Ok(None);
            }
            persist_message(&transaction, &user, &user_parts)?;
            persist_message(&transaction, &assistant, "[]")?;
            if let Some(handoff) = handoff {
                transaction.execute(
                    "INSERT INTO handoff_receipts \
                     (task_id, request_id, user_message_id, assistant_message_id) VALUES (?1, ?2, ?3, ?4)",
                    params![task_id, &handoff.request_id, user.id, assistant.id],
                )?;
            }
            transaction.commit()?;
            Ok(Some(TurnMessages {
                user_message_id: user.id,
                assistant_message_id: assistant.id,
                is_new: true,
            }))
        })?;
        Ok(messages)
    }

    pub fn streaming_reply_agent(
        &self,
        task_id: &str,
        assistant_id: &str,
    ) -> Result<Option<String>> {
        self.with(|c| {
            c.query_row(
                "SELECT agent FROM messages WHERE task_id = ?1 AND id = ?2
             AND role = 'assistant' AND status = 'streaming' AND agent IS NOT NULL",
                params![task_id, assistant_id],
                |row| row.get(0),
            )
            .optional()
        })
    }

    /// Keep accepted input with the original prompt, preserving user/reply pairs, cursors
    /// and handoff IDs. The turn may already have completed by the time its receipt arrives.
    pub fn append_steer(
        &self,
        task_id: &str,
        assistant_id: &str,
        agent: &str,
        part: &Part,
    ) -> Result<(String, usize)> {
        let encoded = serde_json::to_string(part)?;
        self.with(|c| {
            c.query_row(
                "UPDATE messages SET parts = json_insert(parts, '$[#]', json(?3))
                 WHERE task_id = ?1 AND role = 'user' AND rowid = (
                   SELECT MAX(rowid) FROM messages WHERE task_id = ?1 AND rowid < (
                     SELECT rowid FROM messages WHERE task_id = ?1 AND id = ?2
                       AND role = 'assistant' AND agent = ?4
                   )
                 ) RETURNING id, json_array_length(parts) - 1",
                params![task_id, assistant_id, encoded, agent],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
        })
    }

    /// Write the parts of a streaming Message as received so far; its status is untouched.
    pub fn update_parts(&self, id: &str, parts: &[Part]) -> Result<()> {
        let parts_json = serde_json::to_string(parts)?;
        self.with(|c| {
            c.execute(
                "UPDATE messages SET parts = ?1 WHERE id = ?2",
                params![parts_json, id],
            )
        })?;
        Ok(())
    }

    pub fn finish_message(
        &self,
        id: &str,
        parts: &[Part],
        completion: MessageCompletion<'_>,
    ) -> Result<()> {
        let parts_json = serde_json::to_string(parts)?;
        let usage_json = completion.usage.map(serde_json::to_string).transpose()?;
        self.with(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "UPDATE messages SET parts = ?1, status = ?2, duration_ms = ?3, \
                 stop_reason = ?4, usage = ?5 WHERE id = ?6",
                params![
                    parts_json,
                    completion.status,
                    completion.duration_ms,
                    completion.stop_reason,
                    usage_json,
                    id
                ],
            )?;
            tx.execute(
                "UPDATE tasks SET updated_at = ?1 \
                 WHERE id = (SELECT task_id FROM messages WHERE id = ?2)",
                params![now(), id],
            )?;
            if let Some(checkpoint) = completion.checkpoint {
                let (task_id, index): (String, i64) = tx.query_row(
                    "SELECT answer.task_id, (SELECT COUNT(*) FROM messages AS earlier
                     WHERE earlier.task_id = answer.task_id AND earlier.rowid < answer.rowid)
                     FROM messages AS answer WHERE answer.id = ?1",
                    [id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?;
                Self::upsert_session(&tx, &task_id, checkpoint.key, checkpoint.id)?;
                Self::upsert_cursor(&tx, &task_id, checkpoint.key, index)?;
            }
            tx.commit()
        })?;
        Ok(())
    }

    /// Remove `message_id` and everything after it from a Task's transcript.
    ///
    /// Replaying an earlier turn must not resume an ACP session that still remembers the
    /// discarded suffix, so session ids and cursors are cleared in the same transaction.
    /// User-selected config is intentionally kept and will be applied to the fresh session.
    pub fn truncate_messages_from(&self, task_id: &str, message_id: &str) -> Result<bool> {
        let changed_at = now();
        self.with(|c| {
            let rowid: Option<i64> = c
                .query_row(
                    "SELECT rowid FROM messages WHERE id = ?1 AND task_id = ?2",
                    params![message_id, task_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(rowid) = rowid else {
                return Ok(false);
            };

            c.execute_batch("BEGIN IMMEDIATE")?;
            let result = (|| {
                c.execute(
                    "DELETE FROM messages WHERE task_id = ?1 AND rowid >= ?2",
                    params![task_id, rowid],
                )?;
                Self::prune_message_versions(c, task_id)?;
                c.execute("DELETE FROM agent_cursors WHERE task_id = ?1", [task_id])?;
                c.execute("DELETE FROM agent_sessions WHERE task_id = ?1", [task_id])?;
                Self::delete_dev_server_events(c, task_id)?;
                c.execute(
                    "UPDATE tasks SET updated_at = ?1 WHERE id = ?2",
                    params![changed_at, task_id],
                )?;
                Ok::<(), rusqlite::Error>(())
            })();
            match result {
                Ok(()) => {
                    c.execute_batch("COMMIT")?;
                    Ok(true)
                }
                Err(e) => {
                    let _ = c.execute_batch("ROLLBACK");
                    Err(e)
                }
            }
        })
    }

    /// Archive an assistant reply and truncate its transcript, as Regenerate does.
    /// The archived reply remains attached to the prompt above it for transcript paging;
    /// it no longer participates in agent context or agent session replay.
    pub fn archive_reply_and_truncate_from(
        &self,
        task_id: &str,
        user_message_id: &str,
        message_id: &str,
    ) -> Result<bool> {
        let changed_at = now();
        self.with(|c| {
            let rowid: Option<i64> = c
                .query_row(
                    "SELECT rowid FROM messages \
                     WHERE id = ?1 AND task_id = ?2 AND role = 'assistant'",
                    params![message_id, task_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(rowid) = rowid else {
                return Ok(false);
            };

            c.execute_batch("BEGIN IMMEDIATE")?;
            let result = (|| {
                c.execute(
                    "INSERT INTO message_versions \
                     (id, task_id, user_message_id, role, agent, parts, status, created_at, \
                      duration_ms, stop_reason, usage, archived_at) \
                     SELECT id, task_id, ?3, role, agent, parts, status, created_at, \
                            duration_ms, stop_reason, usage, ?4 \
                     FROM messages WHERE id = ?1 AND task_id = ?2",
                    params![message_id, task_id, user_message_id, &changed_at],
                )?;
                c.execute(
                    "DELETE FROM messages WHERE task_id = ?1 AND rowid >= ?2",
                    params![task_id, rowid],
                )?;
                Self::prune_message_versions(c, task_id)?;
                c.execute("DELETE FROM agent_cursors WHERE task_id = ?1", [task_id])?;
                c.execute("DELETE FROM agent_sessions WHERE task_id = ?1", [task_id])?;
                Self::delete_dev_server_events(c, task_id)?;
                c.execute(
                    "UPDATE tasks SET updated_at = ?1 WHERE id = ?2",
                    params![&changed_at, task_id],
                )?;
                Ok::<(), rusqlite::Error>(())
            })();
            match result {
                Ok(()) => {
                    c.execute_batch("COMMIT")?;
                    Ok(true)
                }
                Err(e) => {
                    let _ = c.execute_batch("ROLLBACK");
                    Err(e)
                }
            }
        })
    }

    /// Detached development servers belong to a runtime connection. Rewinding
    /// or regenerating a reply drops that connection and stops its servers, so
    /// out-of-reply server notices retained in `agent_events` must not survive
    /// as stale background cards.
    fn delete_dev_server_events(connection: &Connection, task_id: &str) -> rusqlite::Result<()> {
        connection.execute(
            "DELETE FROM agent_events WHERE task_id = ?1 AND kind = 'runtime.part' \
             AND json_valid(data) AND json_extract(data, '$.part.kind') = 'dev_server'",
            [task_id],
        )?;
        Ok(())
    }

    fn prune_message_versions(connection: &Connection, task_id: &str) -> rusqlite::Result<()> {
        connection.execute(
            "DELETE FROM message_versions WHERE task_id = ?1 \
             AND user_message_id NOT IN \
               (SELECT id FROM messages WHERE task_id = ?1 AND role = 'user')",
            [task_id],
        )?;
        Ok(())
    }

    /// Previous assistant replies grouped by their user prompt, oldest first.
    pub fn message_versions(&self, task_id: &str) -> Result<HashMap<String, Vec<Message>>> {
        self.with(|c| {
            let mut versions: HashMap<String, Vec<Message>> = HashMap::new();
            let mut statement = c.prepare(
                "SELECT user_message_id, id, task_id, role, agent, parts, status, created_at, \
                 duration_ms, stop_reason, usage \
                 FROM message_versions WHERE task_id = ?1 ORDER BY rowid",
            )?;
            let rows = statement.query_map([task_id], |r| {
                let user_message_id: String = r.get(0)?;
                let parts: String = r.get(5)?;
                let usage: Option<String> = r.get(10)?;
                Ok((
                    user_message_id,
                    Message {
                        id: r.get(1)?,
                        task_id: r.get(2)?,
                        role: r.get(3)?,
                        agent: r.get(4)?,
                        parts: serde_json::from_str(&parts).unwrap_or_default(),
                        status: r.get(6)?,
                        created_at: r.get(7)?,
                        duration_ms: r.get(8)?,
                        stop_reason: r.get(9)?,
                        usage: usage.and_then(|u| serde_json::from_str(&u).ok()),
                    },
                ))
            })?;
            for row in rows {
                let (user_message_id, message) = row?;
                versions.entry(user_message_id).or_default().push(message);
            }
            Ok(versions)
        })
    }

    /// Keep a session update that arrived while no reply was streaming for `(task, agent)`.
    pub fn insert_event(
        &self,
        task_id: &str,
        agent: &str,
        kind: &str,
        data: Value,
    ) -> Result<AgentEvent> {
        let e = AgentEvent {
            id: new_id(),
            task_id: task_id.to_string(),
            agent: agent.to_string(),
            kind: kind.to_string(),
            data,
            created_at: now(),
        };
        let data_json = serde_json::to_string(&e.data)?;
        self.with(|c| {
            c.execute(
                "INSERT INTO agent_events (id, task_id, agent, kind, data, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![e.id, e.task_id, e.agent, e.kind, data_json, e.created_at],
            )
        })?;
        Ok(e)
    }

    /// Out-of-reply events of a Task, oldest first.
    pub fn list_events(&self, task_id: &str) -> Result<Vec<AgentEvent>> {
        self.with(|c| {
            c.prepare(
                "SELECT id, task_id, agent, kind, data, created_at FROM agent_events \
                 WHERE task_id = ?1 AND kind != 'provider.raw' ORDER BY rowid",
            )?
            .query_map([task_id], |r| {
                let data: String = r.get(4)?;
                Ok(AgentEvent {
                    id: r.get(0)?,
                    task_id: r.get(1)?,
                    agent: r.get(2)?,
                    kind: r.get(3)?,
                    data: serde_json::from_str(&data).unwrap_or(Value::Null),
                    created_at: r.get(5)?,
                })
            })?
            .collect()
        })
    }

    /// Raw provider envelopes, paginated independently from rendered chat events.
    pub fn runtime_events(&self, task_id: &str, after: i64, limit: i64) -> Result<Value> {
        self.with(|c| {
            let mut statement = c.prepare("SELECT rowid, data FROM agent_events WHERE task_id = ?1 AND kind = 'provider.raw' AND rowid > ?2 ORDER BY rowid LIMIT ?3")?;
            let rows = statement.query_map(params![task_id, after, limit.clamp(1,200)], |r| {
                Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))
            })?.collect::<rusqlite::Result<Vec<_>>>()?;
            let next = rows.last().map(|(id,_)| *id).unwrap_or(after);
            let events:Vec<Value> = rows.into_iter().map(|(_,s)| serde_json::from_str(&s).unwrap_or(Value::Null)).collect();
            Ok(serde_json::json!({"events":events,"next_cursor":next}))
        })
    }

    /// Index of the last transcript message this agent has seen, or -1 if none.
    pub fn cursor(&self, task_id: &str, agent: &str) -> Result<i64> {
        self.with(|c| {
            c.query_row(
                "SELECT last_seen_message_index FROM agent_cursors WHERE task_id = ?1 AND agent = ?2",
                [task_id, agent],
                |r| r.get(0),
            )
            .optional()
            .map(|v| v.unwrap_or(-1))
        })
    }

    pub fn set_cursor(&self, task_id: &str, agent: &str, index: i64) -> Result<()> {
        self.with(|c| Self::upsert_cursor(c, task_id, agent, index))?;
        Ok(())
    }

    fn upsert_cursor(
        c: &Connection,
        task_id: &str,
        agent: &str,
        index: i64,
    ) -> rusqlite::Result<usize> {
        c.execute(
            "INSERT INTO agent_cursors (task_id, agent, last_seen_message_index) VALUES (?1, ?2, ?3) \
             ON CONFLICT(task_id, agent) DO UPDATE SET last_seen_message_index = excluded.last_seen_message_index",
            params![task_id, agent, index],
        )
    }

    /// The runtime session ID last used for `(task, agent)`, if any.
    pub fn session_id(&self, task_id: &str, agent: &str) -> Result<Option<String>> {
        self.with(|c| {
            c.query_row(
                "SELECT session_id FROM agent_sessions WHERE task_id = ?1 AND agent = ?2",
                [task_id, agent],
                |r| r.get(0),
            )
            .optional()
        })
    }

    /// Record the runtime session now serving `(task, agent)`. A `fresh` session has no memory
    /// of the Chat, so the cursor is reset: the next prompt carries the whole transcript.
    /// A resumed session keeps its cursor.
    pub fn begin_session(
        &self,
        task_id: &str,
        agent: &str,
        session_id: &str,
        fresh: bool,
    ) -> Result<()> {
        self.with(|c| {
            let tx = c.unchecked_transaction()?;
            Self::upsert_session(&tx, task_id, agent, session_id)?;
            if fresh {
                tx.execute(
                    "DELETE FROM agent_cursors WHERE task_id = ?1 AND agent = ?2",
                    [task_id, agent],
                )?;
            }
            tx.commit()
        })?;
        Ok(())
    }

    fn upsert_session(
        c: &Connection,
        task_id: &str,
        agent: &str,
        session_id: &str,
    ) -> rusqlite::Result<usize> {
        c.execute(
            "INSERT INTO agent_sessions (task_id, agent, session_id) VALUES (?1, ?2, ?3) \
             ON CONFLICT(task_id, agent) DO UPDATE SET session_id = excluded.session_id",
            params![task_id, agent, session_id],
        )
    }

    /// Config values the user picked for `(task, agent)`, in the order they were first set.
    pub fn config_values(&self, task_id: &str, agent: &str) -> Result<Vec<(String, Value)>> {
        self.with(|c| {
            c.prepare(
                "SELECT config_id, value FROM agent_config WHERE task_id = ?1 AND agent = ?2 ORDER BY rowid",
            )?
            .query_map([task_id, agent], |r| {
                let id: String = r.get(0)?;
                let raw: String = r.get(1)?;
                Ok((id, serde_json::from_str(&raw).unwrap_or(Value::Null)))
            })?
            .collect()
        })
    }

    pub fn set_config_value(
        &self,
        task_id: &str,
        agent: &str,
        config_id: &str,
        value: &Value,
    ) -> Result<()> {
        let raw = serde_json::to_string(value)?;
        self.with(|c| {
            c.execute(
                "INSERT INTO agent_config (task_id, agent, config_id, value) VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(task_id, agent, config_id) DO UPDATE SET value = excluded.value",
                params![task_id, agent, config_id, raw],
            )
        })?;
        Ok(())
    }

    /// Store the provider's raw ID and stop consulting an old ACP model option.
    pub fn set_harness_model(&self, task_id: &str, agent: &str, model: &str) -> Result<()> {
        self.with(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "DELETE FROM agent_config WHERE task_id = ?1 AND agent = ?2 AND config_id = 'model'",
                params![task_id, agent],
            )?;
            tx.execute(
                "INSERT INTO agent_config (task_id, agent, config_id, value) VALUES (?1, ?2, 'linksense_provider_model', ?3)
                 ON CONFLICT(task_id, agent, config_id) DO UPDATE SET value = excluded.value",
                params![task_id, agent, Value::from(model).to_string()],
            )?;
            tx.commit()
        })?;
        Ok(())
    }

    pub fn model_source(
        &self,
        task_id: &str,
        agent: &str,
    ) -> Result<(Option<String>, Option<String>)> {
        let values = self.config_values(task_id, agent)?;
        let field = |key: &str| {
            values.iter().find_map(|(id, value)| {
                (id == key)
                    .then(|| value.as_str().map(str::to_owned))
                    .flatten()
            })
        };
        let provider = field("linksense_provider");
        let mut model = field("linksense_provider_model");
        if let Some(source) = provider.as_deref().filter(|id| !id.is_empty()) {
            if let Some(current) = field("model") {
                let group = format!("linksense-{source}");
                let selected = match agent {
                    "dsh" => serde_json::from_str::<[String; 2]>(&current)
                        .ok()
                        .filter(|[id, _]| *id == group)
                        .map(|[_, model]| model),
                    "pi" => current.strip_prefix(&format!("{group}/")).map(str::to_owned),
                    _ => Some(current),
                };
                if selected.is_some() {
                    model = selected;
                }
            }
        }
        Ok((provider, model))
    }

    /// Empty IDs mark old account-based chats. Never send their history to a new default.
    pub fn runtime_model_source(
        &self,
        task_id: &str,
        agent: &str,
    ) -> Result<(Option<String>, Option<String>)> {
        let (provider, model) = self.model_source(task_id, agent)?;
        if provider.as_deref().is_some_and(|id| !id.is_empty()) {
            return Ok((provider, model));
        }
        if self
            .get_task(task_id)?
            .is_some_and(|task| task.message_count == 0)
        {
            return Ok((None, None));
        }
        if provider.is_some() {
            return Ok((provider, model));
        }
        if let Some(id) = self.resolved_model_provider(task_id, agent)? {
            let model = if model.is_none() && !id.is_empty() {
                self.config_values(task_id, agent)?
                    .into_iter()
                    .find_map(|(key, value)| {
                        if key == "linksense_resolved_model" {
                            value.as_str().map(str::to_owned)
                        } else {
                            None
                        }
                    })
            } else {
                model
            };
            return Ok((Some(id), model));
        }
        // A first send can already have a pending assistant row before the worker opens.
        let legacy = self.with(|c| c.query_row(
            "SELECT EXISTS (SELECT 1 FROM messages WHERE task_id = ?1 AND role = 'assistant' AND status != 'streaming')
             OR EXISTS (SELECT 1 FROM agent_sessions WHERE task_id = ?1 AND agent IN (?2, ?3, ?4))",
            params![task_id, agent, format!("{agent}:native-v1"), format!("{agent}:private-v1")], |row| row.get::<_, bool>(0)
        ))?;
        Ok((legacy.then(String::new), None))
    }

    pub fn remember_model_provider(
        &self,
        task_id: &str,
        agent: &str,
        provider_id: &str,
        model: Option<&str>,
    ) -> Result<()> {
        let value = Value::from(provider_id).to_string();
        self.with(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO agent_config (task_id, agent, config_id, value) VALUES (?1, ?2, 'linksense_resolved_provider', ?3)
                 ON CONFLICT(task_id, agent, config_id) DO UPDATE SET value = excluded.value",
                params![task_id, agent, value],
            )?;
            if let Some(model) = model {
                tx.execute(
                    "INSERT INTO agent_config (task_id, agent, config_id, value) VALUES (?1, ?2, 'linksense_resolved_model', ?3)
                     ON CONFLICT(task_id, agent, config_id) DO UPDATE SET value = excluded.value",
                    params![task_id, agent, Value::from(model).to_string()],
                )?;
            }
            tx.commit()
        })?;
        Ok(())
    }

    pub fn resolved_model_provider(&self, task_id: &str, agent: &str) -> Result<Option<String>> {
        Ok(self
            .config_values(task_id, agent)?
            .into_iter()
            .find_map(|(id, value)| {
                (id == "linksense_resolved_provider")
                    .then(|| value.as_str().map(str::to_owned))
                    .flatten()
            }))
    }

    pub fn pin_model_provider(&self, task_id: &str, agent: &str) -> Result<()> {
        self.with(|c| {
            c.execute(
                "INSERT OR IGNORE INTO agent_config (task_id, agent, config_id, value)
                 SELECT task_id, agent, CASE config_id WHEN 'linksense_resolved_provider' THEN 'linksense_provider'
                     ELSE 'linksense_provider_model' END, value FROM agent_config
                 WHERE task_id = ?1 AND agent = ?2 AND config_id IN ('linksense_resolved_provider', 'linksense_resolved_model') AND value != '\"\"'",
                params![task_id, agent],
            )
        })?;
        Ok(())
    }

    /// A draft can switch providers. An idle pre-provider chat can choose one exactly once.
    /// Keep all messages and use the standard handoff instead of resuming a personal session.
    pub fn select_model_source(
        &self,
        task_id: &str,
        agent: &str,
        provider_id: &str,
        model_id: &str,
    ) -> Result<bool> {
        self.select_model_source_with(task_id, agent, provider_id, model_id, false)
    }

    /// Replace a source whose provider or model disappeared from settings on an idle chat.
    pub fn select_model_source_replacing(
        &self,
        task_id: &str,
        agent: &str,
        provider_id: &str,
        model_id: &str,
    ) -> Result<bool> {
        self.select_model_source_with(task_id, agent, provider_id, model_id, true)
    }

    fn select_model_source_with(
        &self,
        task_id: &str,
        agent: &str,
        provider_id: &str,
        model_id: &str,
        replace_unavailable: bool,
    ) -> Result<bool> {
        self.with(|c| {
            let tx = c.unchecked_transaction()?;
            let empty: bool = tx.query_row(
                &format!("SELECT EXISTS (SELECT 1 FROM ({}) WHERE id = ?1)", Self::EMPTY_TASKS),
                [task_id], |row| row.get(0),
            )?;
            if provider_id.is_empty() || model_id.is_empty() { return Ok(false); }
            let busy: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM messages WHERE task_id = ?1 AND status = 'streaming')
                 OR EXISTS (SELECT 1 FROM queued_messages WHERE task_id = ?1)",
                [task_id], |row| row.get(0),
            )?;
            if busy { return Ok(false); }
            if !empty {
                let has_agent_messages: bool = tx.query_row(
                    "SELECT EXISTS (SELECT 1 FROM messages WHERE task_id = ?1 AND agent = ?2)",
                    params![task_id, agent], |row| row.get(0),
                )?;
                if !has_agent_messages { return Ok(false); }
                if !replace_unavailable {
                    let legacy: bool = tx.query_row(
                        "SELECT NOT EXISTS (SELECT 1 FROM agent_config WHERE task_id = ?1 AND agent = ?2
                           AND config_id IN ('linksense_provider','linksense_resolved_provider') AND value != '\"\"')",
                        params![task_id, agent], |row| row.get(0),
                    )?;
                    if !legacy { return Ok(false); }
                }
            }
            tx.execute(
                "DELETE FROM agent_config WHERE task_id = ?1 AND agent = ?2 AND config_id IN ('model', 'thought_level', 'reasoning_effort', 'linksense_provider', 'linksense_provider_model', 'linksense_resolved_provider', 'linksense_resolved_model')",
                params![task_id, agent],
            )?;
            tx.execute(
                "DELETE FROM agent_sessions WHERE task_id = ?1 AND agent IN (?2, ?3, ?4, ?5)",
                params![task_id, agent, format!("{agent}:native-v1"), format!("{agent}:private-v1"), harness_session_key(agent)],
            )?;
            tx.execute("INSERT INTO agent_config (task_id, agent, config_id, value) VALUES (?1, ?2, 'linksense_provider', ?3)",
                params![task_id, agent, Value::from(provider_id).to_string()])?;
            tx.execute("INSERT INTO agent_config (task_id, agent, config_id, value) VALUES (?1, ?2, 'linksense_provider_model', ?3)",
                params![task_id, agent, Value::from(model_id).to_string()])?;
            tx.commit()?;
            Ok(true)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> Vec<Part> {
        vec![Part::Text {
            text: s.into(),
            meta: None,
            message_id: None,
        }]
    }

    #[test]
    fn projects_tasks_roundtrip() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        assert_eq!(s.list_projects().unwrap().len(), 1);
        assert_eq!(s.get_project(&p.id).unwrap().unwrap().path, "/tmp/demo");
        let t = s.create_task(Some(&p.id), "first").unwrap();
        assert_eq!(s.list_tasks(Some(&p.id)).unwrap()[0].id, t.id);
        assert_eq!(t.updated_at, t.created_at);
        assert_eq!(t.message_count, 0);
        assert!(s.get_task("missing").unwrap().is_none());
    }

    #[test]
    fn projectless_tasks_roundtrip_separately_from_project_tasks() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let project_task = s.create_task(Some(&p.id), "in project").unwrap();
        let projectless_task = s.create_task(None, "no project").unwrap();

        assert_eq!(projectless_task.project_id, None);
        assert_eq!(s.list_tasks(None).unwrap()[0].id, projectless_task.id);
        assert_eq!(s.list_tasks(Some(&p.id)).unwrap()[0].id, project_task.id);
    }

    #[test]
    fn projects_can_be_renamed_and_deleted_with_their_tasks() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let t = s.create_task(Some(&p.id), "chat").unwrap();
        s.insert_message(&t.id, "user", Some("codex"), &text("hi"), "done")
            .unwrap();
        s.begin_session(&t.id, "codex", "session", true).unwrap();

        let renamed = s.rename_project(&p.id, "renamed").unwrap().unwrap();
        assert_eq!(renamed.name, "renamed");
        assert_eq!(renamed.path, p.path);
        assert!(s.rename_project("missing", "x").unwrap().is_none());

        let updated = s
            .update_project(&p.id, "moved", "/tmp/moved")
            .unwrap()
            .unwrap();
        assert_eq!(updated.name, "moved");
        assert_eq!(updated.path, "/tmp/moved");
        assert!(s
            .update_project("missing", "x", "/tmp/x")
            .unwrap()
            .is_none());

        assert!(s.delete_project(&p.id).unwrap());
        assert!(!s.delete_project(&p.id).unwrap());
        assert!(s.get_project(&p.id).unwrap().is_none());
        assert!(s.get_task(&t.id).unwrap().is_none());
        assert!(s.list_messages(&t.id).unwrap().is_empty());
        assert!(s.session_id(&t.id, "codex").unwrap().is_none());
    }

    #[test]
    fn tasks_count_messages_and_can_be_renamed_and_deleted() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let t = s.create_task(Some(&p.id), "New chat").unwrap();
        s.insert_message(&t.id, "user", Some("codex"), &text("hi"), "done")
            .unwrap();
        s.insert_message(&t.id, "assistant", Some("codex"), &[], "streaming")
            .unwrap();
        assert_eq!(s.get_task(&t.id).unwrap().unwrap().message_count, 2);
        assert_eq!(s.list_tasks(Some(&p.id)).unwrap()[0].message_count, 2);

        let renamed = s
            .rename_task(&t.id, "say hi", Some("New chat"))
            .unwrap()
            .unwrap();
        assert_eq!(renamed.title, "say hi");
        assert!(renamed.updated_at >= t.updated_at);
        s.rename_task(&t.id, "Personal title", None).unwrap();
        let stale = s
            .rename_task(&t.id, "Late fallback", Some("say hi"))
            .unwrap()
            .unwrap();
        assert_eq!(stale.title, "Personal title");
        assert!(s.rename_task("missing", "x", None).unwrap().is_none());

        s.set_cursor(&t.id, "codex", 1).unwrap();
        s.begin_session(&t.id, "codex", "sess", true).unwrap();
        s.set_config_value(&t.id, "codex", "model", &Value::from("m"))
            .unwrap();
        assert!(s.delete_task(&t.id).unwrap());
        assert!(!s.delete_task(&t.id).unwrap());
        assert!(s.get_task(&t.id).unwrap().is_none());
        assert!(s.list_messages(&t.id).unwrap().is_empty());
        assert_eq!(s.cursor(&t.id, "codex").unwrap(), -1);
        assert!(s.session_id(&t.id, "codex").unwrap().is_none());
        assert!(s.config_values(&t.id, "codex").unwrap().is_empty());
    }

    #[test]
    fn empty_tasks_are_purged_on_open() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, created_at TEXT NOT NULL);
             CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '');
             CREATE TABLE messages (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), role TEXT NOT NULL, agent TEXT, parts TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
             CREATE TABLE agent_sessions (task_id TEXT NOT NULL, agent TEXT NOT NULL, session_id TEXT NOT NULL, PRIMARY KEY (task_id, agent));
             INSERT INTO projects VALUES ('p', 'demo', '/tmp/demo', '2026-01-01T00:00:00.000Z');
             INSERT INTO tasks VALUES ('kept', 'p', 'kept', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
             INSERT INTO tasks VALUES ('empty', 'p', 'New chat', '2026-01-03T00:00:00.000Z', '2026-01-03T00:00:00.000Z');
             INSERT INTO messages VALUES ('m', 'kept', 'user', 'codex', '[]', 'done', '2026-01-02T00:00:01.000Z');
             INSERT INTO agent_sessions VALUES ('empty', 'codex', 'sess');",
        )
        .unwrap();
        let s = Store::init(conn).unwrap();
        let ids: Vec<String> = s
            .list_tasks(Some("p"))
            .unwrap()
            .into_iter()
            .map(|t| t.id)
            .collect();
        assert_eq!(ids, ["kept"]);
        assert!(s.session_id("empty", "codex").unwrap().is_none());
    }

    #[test]
    fn tasks_list_most_recently_updated_first() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let a = s.create_task(Some(&p.id), "a").unwrap();
        let b = s.create_task(Some(&p.id), "b").unwrap();
        // Newest first when nothing has happened yet.
        let ids: Vec<String> = s
            .list_tasks(Some(&p.id))
            .unwrap()
            .into_iter()
            .map(|t| t.id)
            .collect();
        assert_eq!(ids, [b.id.clone(), a.id.clone()]);
        // A message in `a` makes it the most recent, and the change is visible on the Task.
        std::thread::sleep(std::time::Duration::from_millis(2));
        s.insert_message(&a.id, "user", Some("codex"), &text("hi"), "done")
            .unwrap();
        let listed = s.list_tasks(Some(&p.id)).unwrap();
        assert_eq!(listed[0].id, a.id);
        assert_eq!(listed[0].agent.as_deref(), Some("codex"));
        assert!(listed[0].updated_at > listed[0].created_at);
        // Finishing a reply bumps it too.
        let reply = s
            .insert_message(&b.id, "assistant", Some("codex"), &[], "streaming")
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        s.finish_message(
            &reply.id,
            &text("done"),
            MessageCompletion {
                status: "done",
                duration_ms: 1_234,
                stop_reason: None,
                usage: None,
                checkpoint: None,
            },
        )
        .unwrap();
        assert_eq!(s.list_tasks(Some(&p.id)).unwrap()[0].id, b.id);
        assert_eq!(s.list_messages(&b.id).unwrap()[0].duration_ms, Some(1_234));
    }

    #[test]
    fn pinned_tasks_stay_first_and_can_be_toggled() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let pinned = s.create_task(Some(&p.id), "pinned").unwrap();
        let recent = s.create_task(Some(&p.id), "recent").unwrap();
        assert!(!pinned.pinned);
        assert!(s.set_task_pinned("missing", true).unwrap().is_none());

        std::thread::sleep(std::time::Duration::from_millis(2));
        s.insert_message(&recent.id, "user", Some("codex"), &text("hi"), "done")
            .unwrap();
        let updated = s.set_task_pinned(&pinned.id, true).unwrap().unwrap();
        assert!(updated.pinned);
        let ids: Vec<String> = s
            .list_tasks(Some(&p.id))
            .unwrap()
            .into_iter()
            .map(|t| t.id)
            .collect();
        assert_eq!(ids, [pinned.id.clone(), recent.id.clone()]);

        s.set_task_pinned(&pinned.id, false).unwrap();
        let ids: Vec<String> = s
            .list_tasks(Some(&p.id))
            .unwrap()
            .into_iter()
            .map(|t| t.id)
            .collect();
        assert_eq!(ids, [recent.id, pinned.id]);
    }

    #[test]
    fn pending_messages_are_claimed_once_in_order_and_can_be_recalled_before_running() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "report").unwrap();
        let other = store.create_task(None, "other").unwrap();
        store.append_turn(&task.id, "codex", &text("running"), None).unwrap();

        let first = store.queue_message(&task.id, "codex", &text("first")).unwrap().unwrap();
        let second = store.queue_message(&task.id, "codex", &text("second")).unwrap().unwrap();
        let third = store.queue_message(&task.id, "codex", &text("third")).unwrap().unwrap();
        let pending = store.pending_messages(&task.id).unwrap();
        assert_eq!(pending.iter().map(|item| item.text.as_str()).collect::<Vec<_>>(), ["first", "second", "third"]);
        assert_eq!(store.list_messages(&task.id).unwrap().len(), 2);
        assert!(store.append_turn(&task.id, "codex", &text("newer"), None).unwrap().is_none());
        assert!(store.claim_pending(&task.id, "codex", &third).unwrap().is_none());
        assert!(store.recall_pending(&other.id, &second).unwrap().is_none());
        assert_eq!(store.recall_pending(&task.id, &second).unwrap(), Some(text("second")));
        assert!(store.claim_pending(&task.id, "claude", &first).unwrap().is_none());
        let (user, response) = store.claim_pending(&task.id, "codex", &first).unwrap().unwrap();
        assert_eq!(user.parts, text("first"));
        assert_eq!(response.status, "streaming");
        assert!(store.recall_pending(&task.id, &first).unwrap().is_none());

        store.pause_pending(&task.id, &third).unwrap();
        assert!(store.pending_messages(&task.id).unwrap()[0].paused);
        assert!(store.claim_pending(&task.id, "codex", &third).unwrap().is_none());
        assert_eq!(store.recall_pending(&task.id, &third).unwrap(), Some(text("third")));
    }

    #[test]
    fn interrupted_app_keeps_unstarted_inputs_recoverable_without_replaying_them() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "restart").unwrap();
        store.append_turn(&task.id, "codex", &text("running"), None).unwrap();
        let id = store.queue_message(&task.id, "codex", &text("still a draft")).unwrap().unwrap();
        assert_eq!(store.active_tasks().unwrap(), vec![task.id.clone()]);

        let reopened = Store::init(store.conn.into_inner().unwrap()).unwrap();
        assert!(reopened.active_tasks().unwrap().is_empty());
        assert!(reopened.pending_messages(&task.id).unwrap()[0].paused);
        assert!(reopened.claim_pending(&task.id, "codex", &id).unwrap().is_none());
        assert_eq!(reopened.recall_pending(&task.id, &id).unwrap(), Some(text("still a draft")));
        assert_eq!(reopened.list_messages(&task.id).unwrap().len(), 2);
    }

    #[test]
    fn old_databases_gain_updated_at() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, created_at TEXT NOT NULL);
             CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL, created_at TEXT NOT NULL);
             CREATE TABLE messages (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), role TEXT NOT NULL, agent TEXT, parts TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
             INSERT INTO projects VALUES ('p', 'demo', '/tmp/demo', '2026-01-01T00:00:00.000Z');
             INSERT INTO tasks VALUES ('t', 'p', 'old', '2026-01-02T00:00:00.000Z');
             INSERT INTO messages VALUES ('m', 't', 'user', 'codex', '[]', 'done', '2026-01-02T00:00:01.000Z');",
        )
        .unwrap();
        let s = Store::init(conn).unwrap();
        let t = s.get_task("t").unwrap().unwrap();
        assert_eq!(t.updated_at, "2026-01-02T00:00:00.000Z");
        assert_eq!(t.message_count, 1);
        assert!(!t.pinned);
        assert_eq!(s.list_messages("t").unwrap()[0].duration_ms, None);
        assert_eq!(s.list_tasks(Some("p")).unwrap().len(), 1);

        let projectless = s.create_task(None, "no project").unwrap();
        assert_eq!(projectless.project_id, None);
        assert_eq!(s.list_tasks(None).unwrap()[0].id, projectless.id);
        assert!(s.create_task(Some("missing"), "invalid").is_err());
    }

    #[test]
    fn messages_keep_order_and_parts() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let t = s.create_task(Some(&p.id), "first").unwrap();
        let u = s
            .insert_message(&t.id, "user", Some("claude"), &text("hi"), "done")
            .unwrap();
        let a = s
            .insert_message(&t.id, "assistant", Some("claude"), &[], "streaming")
            .unwrap();
        let parts = vec![
            Part::Thought {
                text: "hmm".into(),
                meta: None,
                message_id: None,
            },
            Part::ToolCall {
                id: "tc1".into(),
                title: "ls".into(),
                kind: "execute".into(),
                status: "completed".into(),
                output: Some("a b".into()),
                content: None,
                locations: None,
                raw_input: None,
                raw_output: None,
                meta: Some(serde_json::Map::from_iter([(
                    "contextCompaction".into(),
                    serde_json::json!({}),
                )])),
            },
            Part::Text {
                text: "hello".into(),
                meta: None,
                message_id: None,
            },
        ];
        s.finish_message(
            &a.id,
            &parts,
            MessageCompletion {
                status: "done",
                duration_ms: 61_000,
                stop_reason: None,
                usage: None,
                checkpoint: None,
            },
        )
        .unwrap();
        let history = s.list_messages(&t.id).unwrap();
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].id, u.id);
        assert_eq!(history[1].parts, parts);
        assert_eq!(history[1].status, "done");
        assert_eq!(history[1].duration_ms, Some(61_000));
        let json = serde_json::to_value(&history[1].parts[1]).unwrap();
        assert_eq!(json["type"], "tool_call");
        assert_eq!(json["output"], "a b");
        assert_eq!(json["_meta"]["contextCompaction"], serde_json::json!({}));
    }

    #[test]
    fn handoff_history_is_recent_and_excludes_non_text_parts() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "Handoff").unwrap();
        store
            .insert_message(&task.id, "user", Some("codex"), &text("older"), "done")
            .unwrap();
        let mut parts = text("visible");
        parts.push(Part::File {
            path: "/private/synthetic".into(),
            name: "private".into(),
        });
        store
            .insert_message(&task.id, "assistant", Some("codex"), &parts, "streaming")
            .unwrap();

        let (messages, truncated) = store.handoff_messages(&task.id, 1).unwrap();
        assert!(truncated);
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].text, "visible");
        assert_eq!(messages[0].status, "streaming");
    }

    #[test]
    fn handoff_receipt_prevents_restarting_a_turn_after_core_reopens() {
        let path = std::env::temp_dir().join(format!("linksense-handoff-{}.sqlite", new_id()));
        let first = Store::open(&path).unwrap();
        let task = first.create_task(None, "Handoff").unwrap();
        let previous = first
            .insert_message(&task.id, "assistant", Some("codex"), &text("ready"), "done")
            .unwrap();
        let handoff = HandoffSend {
            request_id: "request-1".into(),
            last_message_id: previous.id,
        };
        let sent = first
            .append_turn(&task.id, "codex", &text("continue"), Some(&handoff))
            .unwrap()
            .unwrap();
        assert!(sent.is_new);
        drop(first);

        let reopened = Store::open(&path).unwrap();
        let duplicate = reopened
            .append_turn(&task.id, "codex", &text("continue"), Some(&handoff))
            .unwrap()
            .unwrap();
        assert!(!duplicate.is_new);
        assert_eq!(sent.user_message_id, duplicate.user_message_id);
        assert_eq!(sent.assistant_message_id, duplicate.assistant_message_id);
        assert_eq!(reopened.list_messages(&task.id).unwrap().len(), 3);
        assert_eq!(
            reopened.list_messages(&task.id).unwrap()[2].status,
            "cancelled"
        );
        drop(reopened);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn handoff_rejects_a_changed_or_streaming_conversation_without_adding_messages() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "Handoff").unwrap();
        let previous = store
            .insert_message(&task.id, "assistant", Some("codex"), &text("ready"), "done")
            .unwrap();
        let local = store
            .append_turn(&task.id, "codex", &text("Local send"), None)
            .unwrap()
            .unwrap();

        for last_message_id in [previous.id, local.assistant_message_id] {
            let handoff = HandoffSend {
                request_id: "request-2".into(),
                last_message_id,
            };
            assert!(store
                .append_turn(&task.id, "codex", &text("Web follow-up"), Some(&handoff))
                .unwrap()
                .is_none());
        }
        assert_eq!(store.list_messages(&task.id).unwrap().len(), 3);
    }

    #[test]
    fn streaming_messages_are_reaped_on_open() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let t = s.create_task(Some(&p.id), "first").unwrap();
        s.insert_message(&t.id, "user", Some("claude"), &text("hi"), "done")
            .unwrap();
        s.insert_message(
            &t.id,
            "assistant",
            Some("claude"),
            &text("par"),
            "streaming",
        )
        .unwrap();
        assert_eq!(s.reap_streaming().unwrap(), 1);
        let history = s.list_messages(&t.id).unwrap();
        assert_eq!(history[0].status, "done");
        assert_eq!(history[1].status, "cancelled");
        assert_eq!(history[1].parts, text("par"));
        assert_eq!(s.reap_streaming().unwrap(), 0);
    }

    #[test]
    fn truncating_a_transcript_clears_runtime_but_keeps_config() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let t = s.create_task(Some(&p.id), "first").unwrap();
        let first = s
            .insert_message(&t.id, "user", Some("codex"), &text("one"), "done")
            .unwrap();
        let reply = s
            .insert_message(&t.id, "assistant", Some("codex"), &text("two"), "done")
            .unwrap();
        s.insert_message(&t.id, "user", Some("codex"), &text("three"), "done")
            .unwrap();
        s.begin_session(&t.id, "codex", "sess", false).unwrap();
        s.set_cursor(&t.id, "codex", 2).unwrap();
        s.set_config_value(&t.id, "codex", "model", &Value::from("gpt"))
            .unwrap();

        assert!(s.truncate_messages_from(&t.id, &reply.id).unwrap());
        assert_eq!(
            s.list_messages(&t.id)
                .unwrap()
                .into_iter()
                .map(|m| m.id)
                .collect::<Vec<_>>(),
            [first.id]
        );
        assert!(s.session_id(&t.id, "codex").unwrap().is_none());
        assert_eq!(s.cursor(&t.id, "codex").unwrap(), -1);
        assert_eq!(
            s.config_values(&t.id, "codex").unwrap(),
            vec![("model".to_string(), Value::from("gpt"))]
        );
        assert!(!s.truncate_messages_from(&t.id, "missing").unwrap());
    }

    #[test]
    fn archived_replies_survive_regenerate_until_the_prompt_is_rewritten() {
        let s = Store::in_memory().unwrap();
        let t = s.create_task(None, "revisions").unwrap();
        let user = s
            .insert_message(&t.id, "user", Some("codex"), &text("prompt"), "done")
            .unwrap();
        let first = s
            .insert_message(&t.id, "assistant", Some("codex"), &text("first"), "done")
            .unwrap();
        assert!(s
            .archive_reply_and_truncate_from(&t.id, &user.id, &first.id)
            .unwrap());
        assert_eq!(
            s.list_messages(&t.id)
                .unwrap()
                .into_iter()
                .map(|m| m.id)
                .collect::<Vec<_>>(),
            [user.id.clone()]
        );
        let versions = s.message_versions(&t.id).unwrap();
        assert_eq!(
            versions[&user.id].iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
            [first.id.clone()]
        );
        assert_eq!(versions[&user.id][0].parts, text("first"));

        let second = s
            .insert_message(&t.id, "assistant", Some("codex"), &text("second"), "done")
            .unwrap();
        assert!(s
            .archive_reply_and_truncate_from(&t.id, &user.id, &second.id)
            .unwrap());
        let versions = s.message_versions(&t.id).unwrap();
        assert_eq!(
            versions[&user.id].iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
            [first.id.clone(), second.id]
        );
        assert_eq!(versions[&user.id][1].parts, text("second"));

        assert!(s.truncate_messages_from(&t.id, &user.id).unwrap());
        assert!(s.message_versions(&t.id).unwrap().is_empty());
        assert!(!s
            .archive_reply_and_truncate_from(&t.id, &user.id, &first.id)
            .unwrap());
    }

    #[test]
    fn regenerate_and_rewind_drop_stale_dev_server_runtime_parts() {
        let s = Store::in_memory().unwrap();
        let t = s.create_task(None, "servers").unwrap();
        let user = s
            .insert_message(&t.id, "user", Some("codex"), &text("prompt"), "done")
            .unwrap();
        let reply = s
            .insert_message(&t.id, "assistant", Some("codex"), &text("reply"), "done")
            .unwrap();
        let server = || {
            serde_json::json!({
                "key": "dev-server:tool-1",
                "part": {
                    "type": "event",
                    "kind": "dev_server",
                    "data": { "schema_version": 1, "id": "tool-1", "status": "running" }
                }
            })
        };
        s.insert_event(&t.id, "codex", "runtime.part", server())
            .unwrap();
        let change = s
            .insert_event(
                &t.id,
                "codex",
                "runtime.part",
                serde_json::json!({
                    "key": "file-change:tool-1",
                    "part": { "type": "event", "kind": "file.change", "data": {} }
                }),
            )
            .unwrap();
        assert!(s
            .archive_reply_and_truncate_from(&t.id, &user.id, &reply.id)
            .unwrap());
        assert_eq!(s.list_events(&t.id).unwrap(), vec![change.clone()]);

        s.insert_event(&t.id, "codex", "runtime.part", server())
            .unwrap();
        assert!(s.truncate_messages_from(&t.id, &user.id).unwrap());
        assert_eq!(s.list_events(&t.id).unwrap(), vec![change]);
    }

    #[test]
    fn cursor_defaults_and_upserts() {
        let s = Store::in_memory().unwrap();
        assert_eq!(s.cursor("t", "claude").unwrap(), -1);
        s.set_cursor("t", "claude", 3).unwrap();
        assert_eq!(s.cursor("t", "claude").unwrap(), 3);
        s.set_cursor("t", "claude", 5).unwrap();
        assert_eq!(s.cursor("t", "claude").unwrap(), 5);
        assert_eq!(s.cursor("t", "codex").unwrap(), -1);
    }

    #[test]
    fn fresh_session_resets_cursor_resumed_keeps_it() {
        let s = Store::in_memory().unwrap();
        assert!(s.session_id("t", "claude").unwrap().is_none());
        s.set_cursor("t", "claude", 4).unwrap();

        s.begin_session("t", "claude", "sess-1", true).unwrap();
        assert_eq!(
            s.session_id("t", "claude").unwrap().as_deref(),
            Some("sess-1")
        );
        assert_eq!(s.cursor("t", "claude").unwrap(), -1);

        s.set_cursor("t", "claude", 6).unwrap();
        s.begin_session("t", "claude", "sess-1", false).unwrap();
        assert_eq!(s.cursor("t", "claude").unwrap(), 6);

        s.begin_session("t", "claude", "sess-2", true).unwrap();
        assert_eq!(
            s.session_id("t", "claude").unwrap().as_deref(),
            Some("sess-2")
        );
        assert_eq!(s.cursor("t", "claude").unwrap(), -1);
        assert!(s.session_id("t", "codex").unwrap().is_none());
    }

    #[test]
    fn config_values_upsert_and_keep_first_set_order() {
        let s = Store::in_memory().unwrap();
        assert!(s.config_values("t", "codex").unwrap().is_empty());
        s.set_config_value("t", "codex", "model", &Value::from("gpt-5.5"))
            .unwrap();
        s.set_config_value("t", "codex", "fast-mode", &Value::from(true))
            .unwrap();
        s.set_config_value("t", "codex", "model", &Value::from("gpt-5.4"))
            .unwrap();
        assert_eq!(
            s.config_values("t", "codex").unwrap(),
            vec![
                ("model".to_string(), Value::from("gpt-5.4")),
                ("fast-mode".to_string(), Value::from(true)),
            ]
        );
        assert!(s.config_values("t", "claude").unwrap().is_empty());
    }

    #[test]
    fn draft_provider_selection_is_persisted_and_cannot_change_a_running_chat() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "draft").unwrap();
        store
            .begin_session(&task.id, "claude:native-v1", "old", true)
            .unwrap();
        assert!(store
            .select_model_source(&task.id, "claude", "team", "model-a")
            .unwrap());
        assert_eq!(
            store.model_source(&task.id, "claude").unwrap(),
            (Some("team".into()), Some("model-a".into()))
        );
        assert!(store
            .session_id(&task.id, "claude:native-v1")
            .unwrap()
            .is_none());
        store
            .remember_model_provider(&task.id, "claude", "other", None)
            .unwrap();
        store
            .insert_message(&task.id, "user", Some("claude"), &text("hello"), "done")
            .unwrap();
        assert!(!store
            .select_model_source(&task.id, "claude", "", "")
            .unwrap());
        assert_eq!(
            store.model_source(&task.id, "claude").unwrap().0.as_deref(),
            Some("team")
        );
    }

    #[test]
    fn missing_model_source_can_be_replaced_only_on_an_idle_chat() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "chat").unwrap();
        assert!(store
            .select_model_source(&task.id, "codex", "old-provider", "old-model")
            .unwrap());
        store
            .insert_message(&task.id, "user", Some("codex"), &text("hello"), "done")
            .unwrap();
        assert!(!store
            .select_model_source(&task.id, "codex", "new-provider", "new-model")
            .unwrap());
        assert!(store
            .select_model_source_replacing(&task.id, "codex", "new-provider", "new-model")
            .unwrap());
        assert_eq!(
            store.model_source(&task.id, "codex").unwrap(),
            (Some("new-provider".into()), Some("new-model".into()))
        );
        store
            .insert_message(&task.id, "assistant", Some("codex"), &[], "streaming")
            .unwrap();
        assert!(!store
            .select_model_source_replacing(&task.id, "codex", "other", "other-model")
            .unwrap());
    }

    #[test]
    fn shared_model_selection_tracks_native_model_changes() {
        let store = Store::in_memory().unwrap();
        for (agent, value) in [
            ("claude", "next"),
            ("codex", "next"),
            ("pi", "linksense-team/next"),
            ("dsh", r#"["linksense-team","next"]"#),
        ] {
            let task = store.create_task(None, "Draft").unwrap();
            assert!(store
                .select_model_source(&task.id, agent, "team", "initial")
                .unwrap());
            store
                .set_config_value(&task.id, agent, "model", &Value::from(value))
                .unwrap();
            assert_eq!(
                store.model_source(&task.id, agent).unwrap(),
                (Some("team".into()), Some("next".into()))
            );
        }
    }

    #[test]
    fn draft_provider_selections_preserve_raw_model_ids_for_every_agent() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "Draft").unwrap();
        for (agent, model) in [
            ("codex", "vendor/next"),
            ("claude", "vendor/next"),
            ("pi", "linksense-team/a-literal-model"),
            ("dsh", r#"["linksense-team","a-literal-model"]"#),
            ("ai-sdk", "vendor/next"),
        ] {
            let key = format!("{agent}:harness-v2");
            store.begin_session(&task.id, &key, "draft", true).unwrap();
            assert!(store
                .select_model_source(&task.id, agent, "team", model)
                .unwrap());
            assert_eq!(store.session_id(&task.id, &key).unwrap(), None);
            assert_eq!(
                store.runtime_model_source(&task.id, agent).unwrap(),
                (Some("team".into()), Some(model.into())),
            );
        }
    }

    #[test]
    fn remembered_server_binding_does_not_follow_a_new_agent_or_current_account() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "Existing server chat").unwrap();
        store
            .remember_model_provider(&task.id, "pi", "server-account-a", Some("vendor/old"))
            .unwrap();
        store
            .insert_message(
                &task.id,
                "assistant",
                Some("pi"),
                &text("old result"),
                "done",
            )
            .unwrap();
        assert_eq!(
            store.runtime_model_source(&task.id, "pi").unwrap(),
            (Some("server-account-a".into()), Some("vendor/old".into())),
        );
        assert_eq!(
            store.runtime_model_source(&task.id, "ai-sdk").unwrap(),
            (Some(String::new()), None),
        );
        assert!(!store
            .select_model_source(&task.id, "pi", "server-account-b", "vendor/other")
            .unwrap());
    }

    #[test]
    fn reporting_a_harness_provider_does_not_delete_legacy_acp_sessions() {
        let store = Store::in_memory().unwrap();
        for agent in ["pi", "dsh"] {
            let task = store.create_task(None, "Draft").unwrap();
            store
                .begin_session(&task.id, agent, "native", true)
                .unwrap();
            store
                .remember_model_provider(&task.id, agent, "", None)
                .unwrap();
            assert_eq!(
                store.session_id(&task.id, agent).unwrap().as_deref(),
                Some("native")
            );
            store
                .remember_model_provider(&task.id, agent, "team", None)
                .unwrap();
            assert_eq!(
                store.session_id(&task.id, agent).unwrap().as_deref(),
                Some("native")
            );
        }
    }

    #[test]
    fn a_shared_default_is_pinned_only_when_the_draft_starts() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "draft").unwrap();
        store
            .remember_model_provider(&task.id, "claude", "first", None)
            .unwrap();
        assert_eq!(store.model_source(&task.id, "claude").unwrap(), (None, None));
        store
            .remember_model_provider(&task.id, "claude", "second", Some("selected"))
            .unwrap();
        store.pin_model_provider(&task.id, "claude").unwrap();
        store
            .remember_model_provider(&task.id, "claude", "third", None)
            .unwrap();
        assert_eq!(
            store.model_source(&task.id, "claude").unwrap(),
            (Some("second".into()), Some("selected".into()))
        );
    }

    #[test]
    fn finished_messages_keep_stop_reason_and_usage() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let t = s.create_task(Some(&p.id), "first").unwrap();
        let a = s
            .insert_message(&t.id, "assistant", Some("codex"), &[], "streaming")
            .unwrap();
        let usage = serde_json::json!({ "totalTokens": 12, "inputTokens": 10, "outputTokens": 2 });
        s.finish_message(
            &a.id,
            &text("done"),
            MessageCompletion {
                status: "done",
                duration_ms: 5,
                stop_reason: Some("max_tokens"),
                usage: Some(&usage),
                checkpoint: None,
            },
        )
        .unwrap();
        let m = &s.list_messages(&t.id).unwrap()[0];
        assert_eq!(m.stop_reason.as_deref(), Some("max_tokens"));
        assert_eq!(m.usage, Some(usage));
        let json = serde_json::to_value(m).unwrap();
        assert_eq!(json["stop_reason"], "max_tokens");
        assert_eq!(json["usage"]["totalTokens"], 12);
        // Messages that never reported them do not carry the keys at all.
        let u = s
            .insert_message(&t.id, "user", Some("codex"), &text("hi"), "done")
            .unwrap();
        let json = serde_json::to_value(&u).unwrap();
        assert!(json.get("stop_reason").is_none());
        assert!(json.get("usage").is_none());
    }

    #[test]
    fn assistant_completion_commits_the_checkpoint_and_cursor_together() {
        let store = Store::in_memory().unwrap();
        let task = store.create_task(None, "V2").unwrap();
        let key = harness_session_key("pi");
        store
            .begin_session(&task.id, &key, "previous", true)
            .unwrap();
        store.set_cursor(&task.id, &key, 0).unwrap();
        store
            .insert_message(&task.id, "user", Some("pi"), &text("request"), "done")
            .unwrap();
        let reply = store
            .insert_message(&task.id, "assistant", Some("pi"), &[], "streaming")
            .unwrap();
        store.with(|c| c.execute_batch(
            "CREATE TRIGGER reject_fixture_checkpoint BEFORE UPDATE ON agent_sessions
             WHEN NEW.session_id = 'rejected' BEGIN SELECT RAISE(ABORT, 'fixture write failed'); END;",
        )).unwrap();
        let finish = |id| {
            store.finish_message(
                &reply.id,
                &text("answer"),
                MessageCompletion {
                    status: "done",
                    duration_ms: 42,
                    stop_reason: Some("end_turn"),
                    usage: None,
                    checkpoint: Some(SessionCheckpoint { key: &key, id }),
                },
            )
        };

        assert!(finish("rejected").is_err());
        assert_eq!(
            store.list_messages(&task.id).unwrap()[1].status,
            "streaming"
        );
        assert_eq!(store.cursor(&task.id, &key).unwrap(), 0);
        assert_eq!(
            store.session_id(&task.id, &key).unwrap().as_deref(),
            Some("previous")
        );

        finish("accepted").unwrap();
        assert_eq!(store.list_messages(&task.id).unwrap()[1].status, "done");
        assert_eq!(store.cursor(&task.id, &key).unwrap(), 1);
        assert_eq!(
            store.session_id(&task.id, &key).unwrap().as_deref(),
            Some("accepted")
        );
    }

    #[test]
    fn old_databases_gain_stop_reason_and_usage() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, created_at TEXT NOT NULL);
             CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id), title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '');
             CREATE TABLE messages (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), role TEXT NOT NULL, agent TEXT, parts TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, duration_ms INTEGER);
             INSERT INTO projects VALUES ('p', 'demo', '/tmp/demo', '2026-01-01T00:00:00.000Z');
             INSERT INTO tasks VALUES ('t', 'p', 'old', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
             INSERT INTO messages VALUES ('m', 't', 'assistant', 'codex', '[]', 'done', '2026-01-02T00:00:01.000Z', 7);",
        )
        .unwrap();
        let s = Store::init(conn).unwrap();
        let m = &s.list_messages("t").unwrap()[0];
        assert_eq!(m.duration_ms, Some(7));
        assert_eq!(m.stop_reason, None);
        assert_eq!(m.usage, None);
        s.finish_message(
            "m",
            &[],
            MessageCompletion {
                status: "done",
                duration_ms: 7,
                stop_reason: Some("end_turn"),
                usage: None,
                checkpoint: None,
            },
        )
        .unwrap();
        assert_eq!(
            s.list_messages("t").unwrap()[0].stop_reason.as_deref(),
            Some("end_turn")
        );
    }

    #[test]
    fn streaming_parts_are_written_before_finish_and_survive_reaping() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let t = s.create_task(Some(&p.id), "first").unwrap();
        let a = s
            .insert_message(&t.id, "assistant", Some("claude"), &[], "streaming")
            .unwrap();
        let parts = vec![
            Part::Text {
                text: "so far".into(),
                meta: None,
                message_id: None,
            },
            Part::Event {
                kind: "plan".into(),
                data: serde_json::json!({ "sessionUpdate": "plan", "entries": [] }),
            },
        ];
        s.update_parts(&a.id, &parts).unwrap();
        let m = &s.list_messages(&t.id).unwrap()[0];
        assert_eq!(m.parts, parts);
        assert_eq!(m.status, "streaming");
        // A core that died here leaves the parts behind, marked cancelled on the next start.
        assert_eq!(s.reap_streaming().unwrap(), 1);
        let m = &s.list_messages(&t.id).unwrap()[0];
        assert_eq!(m.status, "cancelled");
        assert_eq!(m.parts, parts);
    }

    #[test]
    fn native_event_pagination_is_task_scoped_and_independent_of_chat_events() {
        let s = Store::in_memory().unwrap();
        let a = s.create_task(None, "a").unwrap();
        let b = s.create_task(None, "b").unwrap();
        for (task, seq) in [(&a.id, 1), (&b.id, 2), (&a.id, 3)] {
            s.insert_event(
                task,
                "codex",
                "provider.raw",
                serde_json::json!({"sequence":seq}),
            )
            .unwrap();
        }
        assert!(s.list_events(&a.id).unwrap().is_empty());
        let page = s.runtime_events(&a.id, 0, 1).unwrap();
        assert_eq!(page["events"], serde_json::json!([{"sequence":1}]));
        let next = s
            .runtime_events(&a.id, page["next_cursor"].as_i64().unwrap(), 100)
            .unwrap();
        assert_eq!(next["events"], serde_json::json!([{"sequence":3}]));
        let empty = s
            .runtime_events(&a.id, next["next_cursor"].as_i64().unwrap(), 100)
            .unwrap();
        assert_eq!(empty["events"], serde_json::json!([]));
        assert_eq!(empty["next_cursor"], next["next_cursor"]);
        s.begin_session(&a.id, "codex", "acp-id", true).unwrap();
        s.set_cursor(&a.id, "codex", 8).unwrap();
        s.begin_session(&a.id, "codex:native-v1", "native-id", true)
            .unwrap();
        assert_eq!(s.cursor(&a.id, "codex:native-v1").unwrap(), -1);
        assert_eq!(s.cursor(&a.id, "codex").unwrap(), 8);
    }

    #[test]
    fn agent_events_list_oldest_first_and_go_with_the_task() {
        let s = Store::in_memory().unwrap();
        let p = s.create_project("demo", "/tmp/demo").unwrap();
        let t = s.create_task(Some(&p.id), "first").unwrap();
        let first = s
            .insert_event(
                &t.id,
                "claude",
                "available_commands_update",
                serde_json::json!({ "availableCommands": [] }),
            )
            .unwrap();
        let second = s
            .insert_event(
                &t.id,
                "codex",
                "_codex/thing",
                serde_json::json!({ "x": 1 }),
            )
            .unwrap();
        assert_eq!(s.list_events(&t.id).unwrap(), vec![first.clone(), second]);
        assert_eq!(first.data["availableCommands"], serde_json::json!([]));
        let json = serde_json::to_value(&first).unwrap();
        assert_eq!(json["kind"], "available_commands_update");
        assert_eq!(json["task_id"], t.id);
        assert!(s.list_events("other").unwrap().is_empty());

        // A draft Task (no messages) with events is still purged on open, and deleting a
        // Task or Project takes the events along.
        assert!(s.delete_task(&t.id).unwrap());
        assert!(s.list_events(&t.id).unwrap().is_empty());
        let t2 = s.create_task(Some(&p.id), "second").unwrap();
        s.insert_event(&t2.id, "claude", "plan", serde_json::json!({}))
            .unwrap();
        assert_eq!(s.purge_empty_tasks().unwrap(), 1);
        assert!(s.list_events(&t2.id).unwrap().is_empty());
        let t3 = s.create_task(Some(&p.id), "third").unwrap();
        s.insert_message(&t3.id, "user", Some("codex"), &text("hi"), "done")
            .unwrap();
        s.insert_event(&t3.id, "codex", "plan", serde_json::json!({}))
            .unwrap();
        assert!(s.delete_project(&p.id).unwrap());
        assert!(s.list_events(&t3.id).unwrap().is_empty());
    }
}
