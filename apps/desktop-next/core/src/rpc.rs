//! JSON-RPC 2.0 over stdio: outbound line writer and request dispatch (docs/core-protocol.md).

use std::sync::Arc;
use std::{collections::HashMap, path::PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::agents::{self, Job};
use crate::store::{HandoffSend, Part, Task};
use crate::{Ctx, ReplyKind};

/// Sender of complete JSON lines to the app; a single writer task drains it to stdout.
#[derive(Clone)]
pub struct Outbound(pub mpsc::UnboundedSender<String>);

impl Outbound {
    fn line(&self, v: Value) {
        // If the writer is gone the app has gone away; nothing useful to do.
        let _ = self.0.send(v.to_string());
    }

    pub fn notify(&self, method: &str, params: Value) {
        self.line(json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    pub fn request(&self, id: &str, method: &str, params: Value) {
        self.line(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
    }

    pub fn respond(&self, id: Value, result: Value) {
        self.line(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }

    pub fn respond_error(&self, id: Value, code: i64, message: &str) {
        self.line(
            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }),
        );
    }
}

pub struct RpcError {
    pub code: i64,
    pub message: String,
}

impl RpcError {
    fn invalid_params(message: impl Into<String>) -> Self {
        Self {
            code: -32602,
            message: message.into(),
        }
    }

    fn failed(message: impl Into<String>) -> Self {
        Self {
            code: -32000,
            message: message.into(),
        }
    }
}

impl From<anyhow::Error> for RpcError {
    fn from(e: anyhow::Error) -> Self {
        Self::failed(format!("{e:#}"))
    }
}

fn parse<T: for<'de> Deserialize<'de>>(params: Value) -> Result<T, RpcError> {
    serde_json::from_value(params).map_err(|e| RpcError::invalid_params(e.to_string()))
}

#[derive(Deserialize)]
struct ProjectId {
    project_id: String,
}
#[derive(Deserialize)]
struct TaskList {
    project_id: Option<String>,
}
#[derive(Deserialize)]
struct TaskId {
    task_id: String,
}
#[derive(Deserialize)]
struct ProjectCreate {
    name: String,
    path: String,
}
#[derive(Deserialize)]
struct ProjectRename {
    project_id: String,
    name: String,
}
#[derive(Deserialize)]
struct ProjectUpdate {
    project_id: String,
    name: String,
    path: String,
}
#[derive(Deserialize)]
struct TaskCreate {
    project_id: Option<String>,
    title: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImportedHistoryMessage {
    role: String,
    text: String,
    created_at: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImportTaskHistory {
    project_id: Option<String>,
    title: String,
    agent: String,
    messages: Vec<ImportedHistoryMessage>,
}
#[derive(Deserialize)]
struct TaskRename {
    task_id: String,
    title: String,
    expected_title: Option<String>,
}
#[derive(Deserialize)]
struct TaskPin {
    task_id: String,
    pinned: bool,
}
#[derive(Deserialize)]
struct TaskAgent {
    task_id: String,
    agent: String,
}
#[derive(Deserialize)]
struct AgentId {
    agent: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConfigureLocalClis {
    paths: HashMap<String, PathBuf>,
}
/// What the app attaches to a message: images travel inline, files and folders by path.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Attachment {
    Image { mime_type: String, data: String },
    File { path: String },
}

impl Attachment {
    fn into_part(self) -> Part {
        match self {
            Attachment::Image { mime_type, data } => Part::Image { mime_type, data },
            Attachment::File { path } => {
                let name = std::path::Path::new(&path)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| path.clone());
                Part::File { path, name }
            }
        }
    }
}

#[derive(Deserialize)]
struct ChatSend {
    task_id: String,
    agent: String,
    text: String,
    handoff: Option<HandoffSend>,
    #[serde(default)]
    attachments: Vec<Attachment>,
}
#[derive(Deserialize)]
struct ChatCommand {
    task_id: String,
    agent: String,
    command: String,
    #[serde(default)]
    arguments: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChatSteer {
    task_id: String,
    assistant_message_id: String,
    text: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct QueueMessage {
    task_id: String,
    agent: String,
    text: String,
    #[serde(default)]
    attachments: Vec<Attachment>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecallMessage {
    task_id: String,
    pending_id: String,
}
#[derive(Deserialize)]
struct ChatEdit {
    task_id: String,
    message_id: String,
    agent: String,
    text: String,
    #[serde(default)]
    attachments: Vec<Attachment>,
}
#[derive(Deserialize)]
struct ChatRetry {
    task_id: String,
    message_id: String,
    agent: String,
}

#[derive(Serialize)]
struct HistoryMessage {
    #[serde(flatten)]
    message: crate::store::Message,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    revisions: Vec<crate::store::Message>,
}
#[derive(Deserialize)]
struct AgentSetConfig {
    task_id: String,
    agent: String,
    config_id: String,
    value: Value,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentModelSource {
    task_id: String,
    agent: String,
    provider_id: String,
    model_id: String,
    #[serde(default)]
    replace_unavailable: bool,
}
#[derive(Deserialize)]
struct PermissionRespond {
    request_id: String,
    option_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum ApprovalRespond {
    Permission {
        request_id: String,
        result: PermissionDecision,
    },
    Elicitation {
        request_id: String,
        result: agent_client_protocol::schema::v1::CreateElicitationResponse,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PermissionDecision {
    option_id: Option<String>,
}

/// Handle one app → core request and write its response.
pub async fn dispatch(ctx: Arc<Ctx>, id: Value, method: String, params: Value) {
    match handle(&ctx, &method, params).await {
        Ok(result) => ctx.out.respond(id, result),
        Err(e) => ctx.out.respond_error(id, e.code, &e.message),
    }
}

async fn handle(ctx: &Arc<Ctx>, method: &str, params: Value) -> Result<Value, RpcError> {
    let store = &ctx.store;
    let v = match method {
        "agent.list" => json!(ctx.agents.list()),
        "agent.configure_local_clis" => {
            // Serde also accepts positional arrays for a struct. Only named
            // parameters are part of this privileged host call.
            if !params.is_object() {
                return Err(RpcError::invalid_params(agents::INVALID_PATHS));
            }
            let config: ConfigureLocalClis =
                parse(params).map_err(|_| RpcError::invalid_params(agents::INVALID_PATHS))?;
            ctx.agents
                .configure_local_clis(config.paths)
                .map_err(RpcError::invalid_params)?;
            json!({})
        }
        "project.list" => json!(store.list_projects()?),
        "project.create" => {
            let p: ProjectCreate = parse(params)?;
            json!(store.create_project(&p.name, &p.path)?)
        }
        "project.rename" => {
            let p: ProjectRename = parse(params)?;
            let project = store
                .rename_project(&p.project_id, &p.name)?
                .ok_or_else(|| RpcError::invalid_params("unknown project_id"))?;
            json!(project)
        }
        "project.update" => {
            let p: ProjectUpdate = parse(params)?;
            let previous = store
                .get_project(&p.project_id)?
                .ok_or_else(|| RpcError::invalid_params("unknown project_id"))?;
            let project = store
                .update_project(&p.project_id, &p.name, &p.path)?
                .ok_or_else(|| RpcError::invalid_params("unknown project_id"))?;
            if previous.path != p.path {
                // Existing sessions keep their original working directory. Stop them so
                // the next connect starts cleanly inside the updated source folder.
                for task in store.list_tasks(Some(&p.project_id))? {
                    ctx.agents.drop_task(&ctx.out, &task.id);
                }
            }
            json!(project)
        }
        "project.delete" => {
            let p: ProjectId = parse(params)?;
            // Sessions serving any Chat in this Project go with it.
            for task in store.list_tasks(Some(&p.project_id))? {
                ctx.agents.drop_task(&ctx.out, &task.id);
            }
            if !store.delete_project(&p.project_id)? {
                return Err(RpcError::invalid_params("unknown project_id"));
            }
            json!({})
        }
        "task.list" => {
            let p: TaskList = parse(params)?;
            json!(store.list_tasks(p.project_id.as_deref())?)
        }
        "task.create" => {
            let p: TaskCreate = parse(params)?;
            if let Some(project_id) = p.project_id.as_deref() {
                if store.get_project(project_id)?.is_none() {
                    return Err(RpcError::invalid_params("unknown project_id"));
                }
            }
            json!(store.create_task(p.project_id.as_deref(), &p.title)?)
        }
        "task.import_history" => {
            let p: ImportTaskHistory = parse(params)?;
            if !agents::is_known(&p.agent) {
                return Err(RpcError::invalid_params("unknown agent"));
            }
            let title = p.title.trim();
            if title.is_empty() || title.chars().count() > 240 {
                return Err(RpcError::invalid_params("title is invalid"));
            }
            if p.messages.is_empty() || p.messages.len() > 2_000 {
                return Err(RpcError::invalid_params("messages are invalid"));
            }
            if let Some(project_id) = p.project_id.as_deref() {
                if store.get_project(project_id)?.is_none() {
                    return Err(RpcError::invalid_params("unknown project_id"));
                }
            }
            let mut total_chars = 0usize;
            let mut imported = Vec::with_capacity(p.messages.len());
            for message in p.messages {
                if message.role != "user" && message.role != "assistant" {
                    return Err(RpcError::invalid_params("message role is invalid"));
                }
                let text = message.text.trim();
                if text.is_empty() {
                    continue;
                }
                let chars = text.chars().count();
                total_chars = total_chars.saturating_add(chars);
                if chars > 200_000 || total_chars > 2_000_000 {
                    return Err(RpcError::invalid_params("transcript is too large"));
                }
                let created_at = match message.created_at.as_deref() {
                    Some(value) => {
                        if value.len() > 64 || chrono::DateTime::parse_from_rfc3339(value).is_err() {
                            return Err(RpcError::invalid_params("message timestamp is invalid"));
                        }
                        value.to_string()
                    }
                    None => String::new(),
                };
                imported.push(crate::store::ImportedMessage {
                    role: message.role,
                    text: text.to_string(),
                    created_at,
                });
            }
            if imported.is_empty() {
                return Err(RpcError::invalid_params("transcript is empty"));
            }
            // Fill missing timestamps in order so list ordering stays stable.
            let fallback = chrono::Utc::now();
            let imported_len = imported.len();
            for (index, message) in imported.iter_mut().enumerate() {
                if message.created_at.is_empty() {
                    message.created_at = (fallback - chrono::Duration::milliseconds((imported_len - index) as i64))
                        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
                }
            }
            let task = store.create_task(p.project_id.as_deref(), title)?;
            store.import_messages(&task.id, &p.agent, &imported)?;
            json!(store.get_task(&task.id)?.unwrap_or(task))
        }
        "task.context" => {
            let p: TaskId = parse(params)?;
            let (task, cwd) = task_context(ctx, &p.task_id)?;
            json!({ "task_id": task.id, "project_id": task.project_id, "cwd": cwd })
        }
        "task.rename" => {
            let p: TaskRename = parse(params)?;
            let task = store
                .rename_task(&p.task_id, &p.title, p.expected_title.as_deref())?
                .ok_or_else(|| RpcError::invalid_params("unknown task_id"))?;
            json!(task)
        }
        "task.set_pinned" => {
            let p: TaskPin = parse(params)?;
            let task = store
                .set_task_pinned(&p.task_id, p.pinned)?
                .ok_or_else(|| RpcError::invalid_params("unknown task_id"))?;
            json!(task)
        }
        "task.delete" => {
            let p: TaskId = parse(params)?;
            // Sessions serving the task go with it; their adapters exit.
            ctx.agents.drop_task(&ctx.out, &p.task_id);
            if !store.delete_task(&p.task_id)? {
                return Err(RpcError::invalid_params("unknown task_id"));
            }
            json!({})
        }
        "handoff.history" => {
            let p: TaskId = parse(params)?;
            let task = store
                .get_task(&p.task_id)?
                .ok_or_else(|| RpcError::invalid_params("unknown task_id"))?;
            let (messages, history_truncated) = store.handoff_messages(&p.task_id, 60)?;
            json!({
                "title": task.title,
                "message_count": task.message_count,
                "messages": messages,
                "history_truncated": history_truncated,
            })
        }
        "chat.history" => {
            let p: TaskId = parse(params)?;
            let mut messages = store.list_messages(&p.task_id)?;
            store.reconcile_claude_history(&p.task_id, &mut messages)?;
            let mut revisions_by_user = store.message_versions(&p.task_id)?;
            let mut history = Vec::with_capacity(messages.len());
            let mut current_user: Option<String> = None;
            for mut message in messages {
                if message.role == "user" {
                    current_user = Some(message.id.clone());
                }
                // Never append synthetic indices to an actively streaming transcript.
                if message.role == "assistant" && message.status != "streaming" {
                    crate::file_outputs::enrich(&mut message.parts);
                }
                let mut revisions = if message.role == "assistant" {
                    current_user
                        .as_deref()
                        .and_then(|id| revisions_by_user.remove(id))
                        .unwrap_or_default()
                } else {
                    Vec::new()
                };
                for revision in &mut revisions {
                    crate::file_outputs::enrich(&mut revision.parts);
                }
                history.push(HistoryMessage { message, revisions });
            }
            json!(history)
        }
        "chat.events" => {
            let p: TaskId = parse(params)?;
            json!(store.list_events(&p.task_id)?)
        }
        "runtime.events" => {
            let task_id = params
                .get("task_id")
                .and_then(Value::as_str)
                .ok_or_else(|| RpcError::invalid_params("task_id is required"))?;
            store.runtime_events(
                task_id,
                params.get("after").and_then(Value::as_i64).unwrap_or(0),
                params.get("limit").and_then(Value::as_i64).unwrap_or(100),
            )?
        }
        "chat.send" => {
            let p: ChatSend = parse(params)?;
            chat_send(ctx, p).await?
        }
        "chat.command" => {
            let p: ChatCommand = parse(params)?;
            locate(ctx, &p.task_id, &p.agent)?;
            ctx.agents
                .run_command(&p.task_id, &p.agent, &p.command, &p.arguments)
                .await
                .map_err(RpcError::failed)?;
            json!({})
        }
        "chat.active" => json!(store.active_tasks()?),
        "chat.queue.list" => {
            let p: TaskId = parse(params)?;
            json!(store.pending_messages(&p.task_id)?)
        }
        "chat.queue" => {
            let p: QueueMessage = parse(params)?;
            let (task, _) = locate(ctx, &p.task_id, &p.agent)?;
            if task.message_count == 0 {
                return Err(RpcError::failed("QUEUE_UNAVAILABLE"));
            }
            ctx.agents.admit(&p.agent).map_err(RpcError::failed)?;
            ctx.agents.queue(ctx, &task.id, &p.agent, &message_parts(p.text, p.attachments)?)?;
            json!({})
        }
        "chat.queue.recall" => {
            let p: RecallMessage = parse(params)?;
            let parts = store.recall_pending(&p.task_id, &p.pending_id)?
                .ok_or_else(|| RpcError::failed("QUEUE_UNAVAILABLE"))?;
            ctx.out.notify("chat.queue.changed", json!({ "task_id": p.task_id }));
            json!(parts)
        }
        "chat.steer" => {
            let p: ChatSteer = parse(params)?;
            if p.text.trim().is_empty() || p.assistant_message_id.is_empty() {
                return Err(RpcError::invalid_params("STEER_INVALID_INPUT"));
            }
            let agent = store
                .streaming_reply_agent(&p.task_id, &p.assistant_message_id)?
                .ok_or_else(|| RpcError::failed("STEER_UNAVAILABLE"))?;
            ctx.agents
                .steer(&p.task_id, &agent, &p.assistant_message_id, &p.text)
                .await
                .map_err(RpcError::failed)?;
            let part = Part::Text {
                text: format!("\n\n{}", p.text),
                meta: Some(serde_json::Map::from_iter([("steer".into(), json!(true))])),
                message_id: None,
            };
            let (user_id, index) = store
                .append_steer(&p.task_id, &p.assistant_message_id, &agent, &part)
                .map_err(|_| RpcError::failed("STEER_ACCEPTED_STORAGE_FAILED"))?;
            json!({"task_id":p.task_id, "message_id":user_id, "part_index":index, "part":part})
        }
        "chat.edit" => {
            let p: ChatEdit = parse(params)?;
            chat_edit(ctx, p).await?
        }
        "chat.retry" => {
            let p: ChatRetry = parse(params)?;
            chat_retry(ctx, p).await?
        }
        "chat.cancel" => {
            let p: TaskId = parse(params)?;
            ctx.agents.cancel(&p.task_id);
            json!({})
        }
        "agent.connect" => {
            let p: TaskAgent = parse(params)?;
            let (task, cwd) = locate(ctx, &p.task_id, &p.agent)?;
            let cli = ctx.agents.admit(&p.agent).map_err(RpcError::failed)?;
            ctx.agents
                .connect(ctx, &task.id, &p.agent, &cwd, cli.as_deref());
            json!({})
        }
        "agent.refresh_model_drafts" => {
            let agent = match params.get("agent") {
                Some(Value::String(id)) if agents::is_known(id) => id.as_str(),
                _ => return Err(RpcError::invalid_params("unknown agent")),
            };
            let revoked: Vec<String> = match params.get("revoked") {
                Some(ids) => parse(ids.clone())?,
                None => vec![],
            };
            ctx.agents.refresh_model_drafts(ctx, agent, &revoked)?;
            json!({})
        }
        "agent.disconnect" => {
            let p: AgentId = parse(params)?;
            if !agents::is_known(&p.agent) {
                return Err(RpcError::invalid_params(format!(
                    "unknown agent: {}",
                    p.agent
                )));
            }
            ctx.agents.drop_agent(&ctx.out, &p.agent);
            json!({})
        }
        "agent.set_config" => {
            let p: AgentSetConfig = parse(params)?;
            locate(ctx, &p.task_id, &p.agent)?;
            ctx.agents
                .set_config(&p.task_id, &p.agent, &p.config_id, p.value)
                .await
                .map_err(RpcError::failed)?;
            json!({})
        }
        "agent.select_model_source" => {
            let p: AgentModelSource = parse(params)?;
            let (task, cwd) = locate(ctx, &p.task_id, &p.agent)?;
            let cli = ctx.agents.admit(&p.agent).map_err(RpcError::failed)?;
            ctx.agents.select_model_source(
                ctx,
                &task.id,
                &p.agent,
                &cwd,
                cli.as_deref(),
                &p.provider_id,
                &p.model_id,
                p.replace_unavailable,
            )?;
            json!({})
        }
        "agent.model_source" => {
            let p: TaskAgent = parse(params)?;
            locate(ctx, &p.task_id, &p.agent)?;
            let (provider_id, model_id) = ctx.store.runtime_model_source(&p.task_id, &p.agent)?;
            json!({ "provider_id": provider_id, "model_id": model_id })
        }
        "approval.respond" => {
            let accepted = match parse(params)? {
                ApprovalRespond::Permission { request_id, result } => {
                    ctx.resolve_permission(&request_id, result.option_id.clone())
                        || ctx.resolve_reply(
                            &request_id,
                            Some(ReplyKind::Permission),
                            json!({"option_id":result.option_id}),
                        )
                }
                ApprovalRespond::Elicitation { request_id, result } => {
                    ctx.resolve_reply(&request_id, Some(ReplyKind::Elicitation), json!(result))
                }
            };
            if accepted {
                json!({"ok":true})
            } else {
                json!({"ok":false,"reason":"closed"})
            }
        }
        "permission.respond" => {
            let p: PermissionRespond = parse(params)?;
            if !ctx.resolve_permission(&p.request_id, p.option_id) {
                return Err(RpcError::invalid_params("unknown request_id"));
            }
            json!({})
        }
        _ => {
            return Err(RpcError {
                code: -32601,
                message: format!("method not found: {method}"),
            })
        }
    };
    Ok(v)
}

/// The Task and its working directory for a `(task, agent)` request.
fn locate(ctx: &Arc<Ctx>, task_id: &str, agent: &str) -> Result<(Task, String), RpcError> {
    if !agents::is_known(agent) {
        return Err(RpcError::invalid_params(format!("unknown agent: {agent}")));
    }
    task_context(ctx, task_id)
}

/// Shared authority for both agent execution and host file previews.
fn task_context(ctx: &Arc<Ctx>, task_id: &str) -> Result<(Task, String), RpcError> {
    let task = ctx
        .store
        .get_task(task_id)?
        .ok_or_else(|| RpcError::invalid_params("unknown task_id"))?;
    let cwd = match task.project_id.as_deref() {
        Some(project_id) => {
            ctx.store
                .get_project(project_id)?
                .ok_or_else(|| RpcError::invalid_params("task references an unknown project"))?
                .path
        }
        None => ctx.projectless_dir.clone(),
    };
    Ok((task, cwd))
}

#[cfg(test)]
mod file_context_tests {
    use super::*;
    use std::sync::Mutex;

    #[tokio::test]
    async fn desktop_approval_acknowledges_only_a_pending_receiver() {
        let (out, _lines) = mpsc::unbounded_channel();
        let ctx = Arc::new(Ctx {
            store: crate::store::Store::in_memory().unwrap(),
            out: Outbound(out),
            agents: agents::AgentPool::default(),
            projectless_dir: String::new(),
            permissions: Mutex::default(),
            elicitations: Mutex::default(),
        });
        let (answer, accepted) = tokio::sync::oneshot::channel();
        ctx.register_permission("permission-1".into(), answer);
        let params = json!({
            "kind": "permission",
            "request_id": "permission-1",
            "result": { "option_id": "allow" }
        });
        let receipt = handle(&ctx, "approval.respond", params.clone()).await.ok();
        assert_eq!(receipt, Some(json!({"ok":true})));
        assert_eq!(accepted.await.unwrap(), Some("allow".into()));
        assert_eq!(
            handle(&ctx, "approval.respond", params).await.ok(),
            Some(json!({"ok":false,"reason":"closed"}))
        );
    }

    #[tokio::test]
    async fn desktop_approval_is_scoped_to_the_pending_native_request_kind() {
        let (out, _lines) = mpsc::unbounded_channel();
        let ctx = Arc::new(Ctx {
            store: crate::store::Store::in_memory().unwrap(),
            out: Outbound(out),
            agents: agents::AgentPool::default(),
            projectless_dir: String::new(),
            permissions: Mutex::default(),
            elicitations: Mutex::default(),
        });
        for (kind, event, result) in [
            (ReplyKind::Permission, "permission", json!({"option_id":"allow"})),
            (ReplyKind::Elicitation, "elicitation", json!({"action":"accept","content":{"region":"CA"}})),
        ] {
            let (answer, accepted) = tokio::sync::oneshot::channel();
            ctx.register_reply("native-request".into(), kind, answer);
            let (wrong_kind, wrong_result) = if event == "permission" {
                ("elicitation", json!({"action":"cancel"}))
            } else {
                ("permission", json!({"option_id":"deny"}))
            };
            let reply = |kind, result| handle(&ctx, "approval.respond", json!({
                "kind":kind, "request_id":"native-request", "result":result
            }));
            assert_eq!(reply(wrong_kind, wrong_result).await.ok(), Some(json!({"ok":false,"reason":"closed"})));
            assert_eq!(reply(event, result.clone()).await.ok(), Some(json!({"ok":true})));
            assert_eq!(accepted.await.unwrap(), result);
            assert_eq!(reply(event, result).await.ok(), Some(json!({"ok":false,"reason":"closed"})));
        }
        let (answer, accepted) = tokio::sync::oneshot::channel();
        ctx.register_reply("model-request".into(), ReplyKind::Runtime, answer);
        let invalid = json!({
            "kind":"elicitation", "request_id":"model-request", "result":{"action":"accept"}
        });
        assert_eq!(handle(&ctx, "approval.respond", invalid).await.ok(), Some(json!({"ok":false,"reason":"closed"})));
        let model = json!({"defaultModel":"fixture"});
        assert!(ctx.resolve_reply("model-request", None, model.clone()));
        assert_eq!(accepted.await.unwrap(), model);
    }

    #[tokio::test]
    async fn managed_clis_reject_invalid_snapshots_and_preserve_history_when_unavailable() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let mut ctx = Arc::new(Ctx {
            store: crate::store::Store::in_memory().unwrap(),
            out: Outbound(tx),
            agents: agents::AgentPool::default().with_runtimes(
                serde_json::from_value(json!({"codex":{"command":"worker"}})).unwrap(),
            ),
            projectless_dir: String::new(),
            permissions: Mutex::default(),
            elicitations: Mutex::default(),
        });
        let configure = "agent.configure_local_clis";
        let exe = std::env::current_exe().unwrap();
        let valid = json!({"paths":{"codex":exe}});
        assert_eq!(
            handle(&ctx, configure, valid.clone())
                .await
                .unwrap_err()
                .code,
            -32602
        );
        let agents = &mut Arc::get_mut(&mut ctx).unwrap().agents;
        *agents = std::mem::take(agents).with_managed_clis(true);
        let initial = handle(&ctx, "agent.list", json!({})).await.ok().unwrap();
        assert!(initial
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["available"] == false));
        assert_eq!(handle(&ctx, configure, valid).await.ok(), Some(json!({})));
        for invalid in [
            json!({"paths":{"codex":"relative"}}),
            json!({"paths":{"codex":exe.parent()}}),
            json!({"paths":{"codex":exe.join("missing")}}),
            json!({"paths":{"pi":exe}}),
            json!({"paths":{"claude":exe}}),
            json!({"paths":{"dsh":exe,"unknown":exe}}),
            json!({"paths":{"codex":null}}),
            json!({"paths":{}, "extra":true}),
            json!([{"codex":exe}]),
            json!({}),
        ] {
            let error = handle(&ctx, configure, invalid).await.unwrap_err();
            assert_eq!(error.code, -32602);
            assert_eq!(error.message, "RUNTIME_INVALID_PATHS");
        }
        let agents = handle(&ctx, "agent.list", json!({})).await.ok().unwrap();
        for agent in agents.as_array().unwrap() {
            assert_eq!(agent["available"], agent["id"] == "codex");
        }
        assert!(!agents
            .to_string()
            .contains(exe.file_name().unwrap().to_str().unwrap()));
        let task = ctx.store.create_task(None, "report").unwrap();
        let parts = message_parts("old".into(), vec![]).ok().unwrap();
        let user = ctx
            .store
            .insert_message(&task.id, "user", Some("codex"), &parts, "done")
            .unwrap();
        let answer = ctx
            .store
            .insert_message(&task.id, "assistant", Some("codex"), &[], "done")
            .unwrap();
        let params = json!({"task_id":task.id});
        let before = handle(&ctx, "chat.history", params.clone())
            .await
            .ok()
            .unwrap();
        assert!(handle(&ctx, configure, json!({"paths":{}})).await.is_ok());
        for (method, id) in [
            ("agent.connect", ""),
            ("chat.send", ""),
            ("chat.edit", user.id.as_str()),
            ("chat.retry", answer.id.as_str()),
        ] {
            let params = json!({"task_id":task.id, "agent":"codex", "text":"new", "message_id":id});
            let err = handle(&ctx, method, params).await.unwrap_err();
            assert_eq!(err.code, -32000);
            assert_eq!(err.message, "RUNTIME_UNAVAILABLE");
        }
        assert_eq!(
            handle(&ctx, "chat.history", params).await.ok(),
            Some(before)
        );
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn steer_rejects_invalid_or_inactive_requests_without_scheduling_work() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let ctx = Arc::new(Ctx {
            store: crate::store::Store::in_memory().unwrap(),
            out: Outbound(tx),
            agents: crate::agents::AgentPool::default(),
            projectless_dir: String::new(),
            permissions: Mutex::default(),
            elicitations: Mutex::default(),
        });
        let task = ctx.store.create_task(None, "report").unwrap();
        for (params, code) in [
            (
                json!({"task_id":task.id,"assistant_message_id":"stale","text":" "}),
                -32602,
            ),
            (
                json!({"task_id":task.id,"assistant_message_id":"stale","text":"x","attachments":[]}),
                -32602,
            ),
            (
                json!({"task_id":task.id,"assistant_message_id":"stale","text":"x"}),
                -32000,
            ),
        ] {
            let err = handle(&ctx, "chat.steer", params).await.unwrap_err();
            assert_eq!(err.code, code);
        }
        assert!(ctx.store.list_messages(&task.id).unwrap().is_empty());
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn chat_history_exposes_archived_replies_only_as_revisions() {
        let (tx, _rx) = mpsc::unbounded_channel();
        let ctx = Arc::new(Ctx {
            store: crate::store::Store::in_memory().unwrap(),
            out: Outbound(tx),
            agents: crate::agents::AgentPool::default(),
            projectless_dir: String::new(),
            permissions: Mutex::default(),
            elicitations: Mutex::default(),
        });
        let task = ctx.store.create_task(None, "Revisions").unwrap();
        let user = ctx
            .store
            .insert_message(&task.id, "user", Some("codex"), &[Part::Text {
                text: "prompt".into(), meta: None, message_id: None,
            }], "done")
            .unwrap();
        let first = ctx
            .store
            .insert_message(&task.id, "assistant", Some("codex"), &[Part::Text {
                text: "first".into(), meta: None, message_id: None,
            }], "done")
            .unwrap();
        assert!(ctx.store
            .archive_reply_and_truncate_from(&task.id, &user.id, &first.id)
            .unwrap());
        let current = ctx
            .store
            .insert_message(&task.id, "assistant", Some("codex"), &[Part::Text {
                text: "current".into(), meta: None, message_id: None,
            }], "done")
            .unwrap();

        let history = handle(&ctx, "chat.history", json!({"task_id": task.id}))
            .await
            .unwrap_or_else(|e| panic!("{}", e.message));
        assert_eq!(history.as_array().unwrap().len(), 2);
        assert!(history[0].get("revisions").is_none());
        assert_eq!(history[1]["id"], current.id);
        assert_eq!(history[1]["revisions"].as_array().unwrap().len(), 1);
        assert_eq!(history[1]["revisions"][0]["id"], first.id);
        assert_eq!(history[1]["revisions"][0]["parts"][0]["text"], "first");
        assert!(ctx.store.list_messages(&task.id).unwrap().iter().all(|m| m.id != first.id));
    }

    #[tokio::test]
    async fn preview_context_matches_execution_and_legacy_history_is_enriched_without_rewriting() {
        let (tx, _rx) = mpsc::unbounded_channel();
        let ctx = Arc::new(Ctx {
            store: crate::store::Store::in_memory().unwrap(),
            out: Outbound(tx),
            agents: crate::agents::AgentPool::default(),
            projectless_dir: "/workspace/Application Support/projectless".into(),
            permissions: Mutex::default(),
            elicitations: Mutex::default(),
        });
        let task = ctx.store.create_task(None, "report").unwrap();
        let context = handle(&ctx, "task.context", json!({"task_id":task.id}))
            .await
            .unwrap_or_else(|e| panic!("{}", e.message));
        assert_eq!(context.get("project_id"), Some(&Value::Null));
        assert_eq!(
            context["cwd"],
            locate(&ctx, &task.id, "codex")
                .unwrap_or_else(|e| panic!("{}", e.message))
                .1
        );
        assert!(handle(&ctx, "task.context", json!({"task_id":"missing"}))
            .await
            .is_err());
        let project = ctx
            .store
            .create_project("project", "/workspace/project")
            .unwrap();
        let project_task = ctx.store.create_task(Some(&project.id), "report").unwrap();
        let project_context = handle(&ctx, "task.context", json!({"task_id":project_task.id}))
            .await
            .unwrap_or_else(|e| panic!("{}", e.message));
        assert_eq!(project_context["project_id"], project.id);
        assert_eq!(project_context["cwd"], project.path);
        assert_eq!(
            task_context(&ctx, &project_task.id)
                .unwrap_or_else(|e| panic!("{}", e.message))
                .1,
            project.path
        );
        let part: Part = serde_json::from_value(json!({"type":"tool_call","id":"write","title":"Write","kind":"edit","status":"completed","_meta":{"claudeCode":{"toolName":"Write"}},"raw_input":{"file_path":"report.md"}})).unwrap();
        ctx.store
            .insert_message(&task.id, "assistant", Some("claude"), &[part], "done")
            .unwrap();
        let history = handle(&ctx, "chat.history", json!({"task_id":task.id}))
            .await
            .unwrap_or_else(|e| panic!("{}", e.message));
        assert_eq!(history[0]["parts"][1]["kind"], "file.output");
        assert_eq!(ctx.store.list_messages(&task.id).unwrap()[0].parts.len(), 1);
    }

    #[tokio::test]
    async fn chat_history_uses_claude_blocks_to_remove_only_a_confirmed_mirror() {
        let (tx, _rx) = mpsc::unbounded_channel();
        let ctx = Arc::new(Ctx {
            store: crate::store::Store::in_memory().unwrap(),
            out: Outbound(tx),
            agents: crate::agents::AgentPool::default(),
            projectless_dir: String::new(),
            permissions: Mutex::default(),
            elicitations: Mutex::default(),
        });
        let task = ctx.store.create_task(None, "Claude history").unwrap();
        let cases: [(&str, &str, &[&str], &[&str], &[&str]); 4] = [
            (
                "mirrored",
                "done",
                &["Last", "First", "Last"],
                &["First", "Last"],
                &["First", "Last"],
            ),
            (
                "repeated",
                "done",
                &["Echo", "Echo"],
                &["Echo", "Echo"],
                &["Echo", "Echo"],
            ),
            (
                "unrecorded",
                "done",
                &["Keep", "Keep"],
                &[],
                &["Keep", "Keep"],
            ),
            (
                "streaming",
                "streaming",
                &["Partial", "Partial"],
                &["Partial"],
                &["Partial", "Partial"],
            ),
        ];

        for (id, status, stored, canonical, _) in cases {
            let parts = stored
                .iter()
                .map(|text| Part::Text {
                    text: (*text).into(),
                    message_id: Some(id.into()),
                    meta: None,
                })
                .collect::<Vec<_>>();
            ctx.store
                .insert_message(&task.id, "assistant", Some("claude"), &parts, status)
                .unwrap();
            for text in canonical {
                ctx.store
                    .insert_event(
                        &task.id,
                        "claude",
                        "provider.raw",
                        json!({"data":{"type":"assistant","parent_tool_use_id":null,
                            "message":{"id":id,"content":[{"type":"text","text":text}]}}}),
                    )
                    .unwrap();
            }
        }

        let history = handle(&ctx, "chat.history", json!({"task_id":task.id}))
            .await
            .unwrap_or_else(|e| panic!("{}", e.message));
        let raw_history = ctx.store.list_messages(&task.id).unwrap();
        for (index, (_, _, stored, _, expected)) in cases.into_iter().enumerate() {
            let text = history[index]["parts"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|part| part["text"].as_str())
                .collect::<Vec<_>>();
            assert_eq!(text, expected);
            assert_eq!(raw_history[index].parts.len(), stored.len());
        }
    }
}

async fn chat_send(ctx: &Arc<Ctx>, p: ChatSend) -> Result<Value, RpcError> {
    let store = &ctx.store;
    let (task, cwd) = locate(ctx, &p.task_id, &p.agent)?;

    if let Some(handoff) = &p.handoff {
        if handoff.request_id.is_empty()
            || handoff.request_id.len() > 128
            || handoff.last_message_id.is_empty()
            || handoff.last_message_id.len() > 128
            || !p.attachments.is_empty()
        {
            return Err(RpcError::invalid_params("invalid text handoff request"));
        }
    }

    let parts = message_parts(p.text, p.attachments)?;
    let cli = ctx.agents.admit(&p.agent).map_err(RpcError::failed)?;
    let messages = store
        .append_turn(&task.id, &p.agent, &parts, p.handoff.as_ref())?
        .ok_or_else(|| RpcError {
            code: -32009,
            message: if p.handoff.is_some() { "handoff task changed" } else { "QUEUE_ADVANCING" }.into(),
        })?;
    if messages.is_new {
        if task.message_count == 0 {
            ctx.agents.release_other_draft_agents(&ctx.out, &task.id, &p.agent);
        }
        // The agent connection assembles the prompt against its existing session.
        ctx.agents.send(
            ctx,
            &task.id,
            &p.agent,
            &cwd,
            cli.as_deref(),
            Job {
                user_message_id: messages.user_message_id.clone(),
                assistant_message_id: messages.assistant_message_id.clone(),
            },
        );
    }
    Ok(json!({
        "user_message_id": messages.user_message_id,
        "assistant_message_id": messages.assistant_message_id
    }))
}

/// Edit a user turn by rewinding the transcript to that point and replaying it. The
/// filesystem is deliberately left alone; this is Claude Code's "restore conversation"
/// behavior, not a source-control rollback.
async fn chat_edit(ctx: &Arc<Ctx>, p: ChatEdit) -> Result<Value, RpcError> {
    let store = &ctx.store;
    let (task, cwd) = locate(ctx, &p.task_id, &p.agent)?;
    let transcript = replayable_transcript(store.list_messages(&task.id)?)?;
    let target = transcript
        .iter()
        .find(|m| m.id == p.message_id)
        .ok_or_else(|| RpcError::invalid_params("unknown message_id"))?;
    if target.role != "user" {
        return Err(RpcError::invalid_params(
            "chat.edit requires a user message",
        ));
    }
    let parts = message_parts(p.text, p.attachments)?;
    let cli = ctx.agents.admit(&p.agent).map_err(RpcError::failed)?;

    ctx.agents.drop_task(&ctx.out, &task.id);
    if !store.truncate_messages_from(&task.id, &target.id)? {
        return Err(RpcError::invalid_params("unknown message_id"));
    }
    let user = store.insert_message(&task.id, "user", Some(&p.agent), &parts, "done")?;
    let assistant =
        store.insert_message(&task.id, "assistant", Some(&p.agent), &[], "streaming")?;
    ctx.agents.send(
        ctx,
        &task.id,
        &p.agent,
        &cwd,
        cli.as_deref(),
        Job {
            user_message_id: user.id.clone(),
            assistant_message_id: assistant.id.clone(),
        },
    );
    Ok(json!({ "user_message_id": user.id, "assistant_message_id": assistant.id }))
}

/// Retry a terminal assistant turn without duplicating the user prompt above it.
async fn chat_retry(ctx: &Arc<Ctx>, p: ChatRetry) -> Result<Value, RpcError> {
    let store = &ctx.store;
    let (task, cwd) = locate(ctx, &p.task_id, &p.agent)?;
    let transcript = replayable_transcript(store.list_messages(&task.id)?)?;
    let index = transcript
        .iter()
        .position(|m| m.id == p.message_id)
        .ok_or_else(|| RpcError::invalid_params("unknown message_id"))?;
    let target = &transcript[index];
    if target.role != "assistant" {
        return Err(RpcError::invalid_params(
            "chat.retry requires an assistant message",
        ));
    }
    let user = index
        .checked_sub(1)
        .and_then(|i| transcript.get(i))
        .filter(|m| m.role == "user")
        .ok_or_else(|| RpcError::invalid_params("assistant message has no user prompt"))?;
    let user_message_id = user.id.clone();
    let cli = ctx.agents.admit(&p.agent).map_err(RpcError::failed)?;

    ctx.agents.drop_task(&ctx.out, &task.id);
    if !store.archive_reply_and_truncate_from(&task.id, &user_message_id, &target.id)? {
        return Err(RpcError::invalid_params("unknown message_id"));
    }
    let assistant =
        store.insert_message(&task.id, "assistant", Some(&p.agent), &[], "streaming")?;
    ctx.agents.send(
        ctx,
        &task.id,
        &p.agent,
        &cwd,
        cli.as_deref(),
        Job {
            user_message_id,
            assistant_message_id: assistant.id.clone(),
        },
    );
    Ok(json!({ "assistant_message_id": assistant.id }))
}

fn message_parts(text: String, attachments: Vec<Attachment>) -> Result<Vec<Part>, RpcError> {
    let mut parts = Vec::with_capacity(1 + attachments.len());
    if !text.trim().is_empty() {
        parts.push(Part::Text {
            text,
            meta: None,
            message_id: None,
        });
    }
    parts.extend(attachments.into_iter().map(Attachment::into_part));
    if parts.is_empty() {
        return Err(RpcError::invalid_params("empty message"));
    }
    Ok(parts)
}

fn replayable_transcript(
    messages: Vec<crate::store::Message>,
) -> Result<Vec<crate::store::Message>, RpcError> {
    if messages.iter().any(|m| m.status == "streaming") {
        return Err(RpcError::failed(
            "stop the current response before replaying a turn",
        ));
    }
    Ok(messages)
}
