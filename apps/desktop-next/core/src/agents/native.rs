//! A native worker owns one provider session. Core remains the sole Chat store.
use super::*;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[derive(Clone, Debug, Deserialize)]
pub struct RuntimeSpec {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

impl RuntimeSpec {
    fn worker_command(
        &self,
        agent: &str,
        cli: Option<&Path>,
    ) -> Result<tokio::process::Command, &'static str> {
        let mut worker = tokio::process::Command::new(&self.command);
        worker.args(&self.args).envs(&self.env);
        let selected = match agent {
            "codex" => Some("LINKSENSE_CODEX_BIN"),
            "claude" => Some("LINKSENSE_CLAUDE_BIN"),
            _ => None,
        };
        for key in [
            "LINKSENSE_CODEX_BIN",
            "LINKSENSE_CLAUDE_BIN",
            "LINKSENSE_PI_BIN",
            "LINKSENSE_DSH_BIN",
        ] {
            if Some(key) != selected {
                worker.env_remove(key);
            }
        }
        if let Some(path) = cli {
            worker.env(selected.ok_or(UNAVAILABLE)?, path);
        }
        Ok(worker)
    }
}

type Pending = Arc<Mutex<HashMap<String, oneshot::Sender<Result<Value, String>>>>>;
struct NativeClient {
    tx: mpsc::UnboundedSender<Value>,
    pending: Pending,
    closed: tokio::sync::watch::Receiver<bool>,
}
impl NativeClient {
    fn request(
        &self,
        method: &str,
        params: Value,
    ) -> impl std::future::Future<Output = Result<Value, String>> {
        let (tx, rx) = oneshot::channel();
        self.dispatch(method, params, tx);
        async move { rx.await.map_err(|_| "native runtime exited".to_string())? }
    }

    fn dispatch(
        &self,
        method: &str,
        params: Value,
        reply: oneshot::Sender<Result<Value, String>>,
    ) -> String {
        let id = new_id();
        self.pending.lock().unwrap().insert(id.clone(), reply);
        if *self.closed.borrow()
            || self
                .tx
                .send(json!({"id": &id, "method": method, "params": params}))
                .is_err()
        {
            self.pending.lock().unwrap().remove(&id);
        }
        id
    }
}

fn resumable_session(store: &Store, task_id: &str, key: &str) -> anyhow::Result<Option<String>> {
    // A prewarmed or interrupted first turn has no completed checkpoint to resume.
    if store.cursor(task_id, key)? < 0 {
        return Ok(None);
    }
    store.session_id(task_id, key)
}

impl Connection {
    pub(super) async fn run_native(
        &self,
        spec: &RuntimeSpec,
        mut cli: Option<PathBuf>,
        queued: &mut VecDeque<PromptWork>,
        commands: &mut mpsc::UnboundedReceiver<Command>,
        cancels: &mut mpsc::UnboundedReceiver<()>,
    ) -> Result<(), String> {
        let mut refreshing = false;
        loop {
            let worker = spec.worker_command(&self.agent, cli.as_deref())?;
            match self
                .run_worker(worker, queued, commands, cancels, refreshing)
                .await?
            {
                WorkerExit::Closed => return Ok(()),
                WorkerExit::RefreshDraft => {
                    cli = self.ctx.agents.admit(&self.agent)?;
                    refreshing = self
                        .ctx
                        .store
                        .get_task(&self.task_id)
                        .map_err(|e| e.to_string())?
                        .is_some_and(|task| task.message_count == 0);
                    self.status("starting", None);
                }
            }
        }
    }

    async fn run_worker(
        &self,
        mut worker: tokio::process::Command,
        queued: &mut VecDeque<PromptWork>,
        commands: &mut mpsc::UnboundedReceiver<Command>,
        cancels: &mut mpsc::UnboundedReceiver<()>,
        refreshing: bool,
    ) -> Result<WorkerExit, String> {
        let mut child = worker
            .current_dir(&self.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut stdin = child.stdin.take().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let (tx, mut rx) = mpsc::unbounded_channel::<Value>();
        let pending: Pending = Arc::default();
        let (closed_tx, closed) = tokio::sync::watch::channel(false);
        let writer = tokio::spawn(async move {
            while let Some(value) = rx.recv().await {
                if stdin
                    .write_all(format!("{value}\n").as_bytes())
                    .await
                    .is_err()
                {
                    break;
                }
            }
        });
        let client = NativeClient {
            tx: tx.clone(),
            pending: pending.clone(),
            closed: closed.clone(),
        };
        let updates = self.clone();
        let accepting_events = Arc::new(AtomicBool::new(true));
        let accepting_reader_events = accepting_events.clone();
        let requests: Arc<Mutex<HashMap<String, String>>> = Arc::default();
        let pending_requests = requests.clone();
        let reader = tokio::spawn(async move {
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(v) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let id = v["id"].as_str();
                if let Some(method) = v["method"].as_str() {
                    let p = v["params"].clone();
                    if let Some(id) = id {
                        let key = new_id();
                        let (answer, reply) = oneshot::channel();
                        let kind = match method {
                            "permission.request" => ReplyKind::Permission,
                            "elicitation.request" => ReplyKind::Elicitation,
                            _ => ReplyKind::Runtime,
                        };
                        updates.ctx.register_reply(key.clone(), kind, answer);
                        pending_requests
                            .lock()
                            .unwrap()
                            .insert(id.to_string(), key.clone());
                        let model_request = matches!(
                            method,
                            "model-provider.resolve" | "shared-model-provider.resolve"
                        );
                        // The worker never selects the provider identity or task scope.
                        let mut p = if model_request { json!({}) } else { p };
                        p["request_id"] = json!(key);
                        p["task_id"] = json!(updates.task_id);
                        p["agent"] = json!(updates.agent);
                        if model_request {
                            let Ok((provider, model)) = updates.runtime_model_source() else {
                                updates.ctx.forget_reply(&key);
                                pending_requests.lock().unwrap().remove(id);
                                let _ = tx.send(json!({"id":id,"result":{"error":"MODEL_PROVIDER_KEY_UNAVAILABLE"}}));
                                continue;
                            };
                            if let Some(provider) = provider {
                                p["provider_id"] = json!(provider);
                            }
                            if let Some(model) = model {
                                p["model_id"] = json!(model);
                            }
                        }
                        let expected_provider = p["provider_id"].as_str().map(str::to_owned);
                        let expected_model = p["model_id"].as_str().map(str::to_owned);
                        updates.ctx.out.request(&key, method, p);
                        let tx = tx.clone();
                        let id = id.to_string();
                        let ctx = updates.ctx.clone();
                        let keys = pending_requests.clone();
                        let task_id = updates.task_id.clone();
                        let agent = updates.agent.clone();
                        tokio::spawn(async move {
                            let result = reply.await;
                            ctx.forget_reply(&key);
                            if keys.lock().unwrap().remove(&id).is_none() {
                                return;
                            }
                            let mut result = result.unwrap_or_else(|_| {
                                if model_request {
                                    json!({"error":"MODEL_PROVIDER_KEY_UNAVAILABLE"})
                                } else {
                                    json!({"action":"cancel", "option_id":null})
                                }
                            });
                            if model_request && result.get("error").is_none() {
                                let provider =
                                    result["providerId"].as_str().filter(|id| !id.is_empty());
                                let model =
                                    result["defaultModel"].as_str().filter(|id| !id.is_empty());
                                match (provider, model) {
                                    (Some(provider), Some(model))
                                        if expected_provider
                                            .as_deref()
                                            .is_none_or(|id| id == provider)
                                            && expected_model
                                                .as_deref()
                                                .is_none_or(|id| id == model) =>
                                    {
                                        if ctx
                                            .store
                                            .remember_model_provider(
                                                &task_id,
                                                &agent,
                                                provider,
                                                Some(model),
                                            )
                                            .is_err()
                                        {
                                            result = json!({"error":"MODEL_PROVIDER_SAVE_FAILED"});
                                        }
                                    }
                                    _ => result = json!({"error":"MODEL_PROVIDER_INCOMPATIBLE"}),
                                }
                            }
                            let _ = tx.send(json!({"id":id,"result":result}));
                        });
                    } else {
                        if method == "runtime.request.cancelled" {
                            let key = pending_requests
                                .lock()
                                .unwrap()
                                .remove(p["id"].as_str().unwrap_or(""));
                            if let Some(key) = key {
                                updates.ctx.forget_reply(&key);
                                updates.ctx.out.notify(
                                    "runtime.request.closed",
                                    json!({"request_id":key,"task_id":updates.task_id}),
                                );
                            }
                            continue;
                        }
                        if accepting_reader_events.load(Ordering::Relaxed) {
                            updates.on_native(method, p);
                        }
                    }
                } else if let Some(id) = id {
                    if let Some(reply) = pending.lock().unwrap().remove(id) {
                        let result = if v.get("error").is_some() {
                            Err(v["error"]["message"]
                                .as_str()
                                .unwrap_or("native runtime error")
                                .into())
                        } else {
                            Ok(v["result"].clone())
                        };
                        let _ = reply.send(result);
                    }
                }
            }
            let _ = closed_tx.send(true);
            pending.lock().unwrap().clear();
        });
        let mut closed = closed;
        let result = tokio::select! {
            result = self.serve_native(&client, commands, cancels, queued, refreshing) => result,
            _ = closed.changed() => Err("native runtime exited".to_string()),
        };
        // Once this connection is closing, late runtime.part notices from its
        // worker (for example a detached server stopped during Retry) belong to
        // the discarded reply and must not be appended to the task event log.
        accepting_events.store(false, Ordering::Relaxed);
        for (_, key) in requests.lock().unwrap().drain() {
            self.ctx.forget_reply(&key);
            self.ctx.out.notify(
                "runtime.request.closed",
                json!({"request_id": key, "task_id": self.task_id}),
            );
        }
        // EOF lets the worker close the SDK/App Server and its child processes first.
        writer.abort();
        if tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await
            .is_err()
        {
            let _ = child.kill().await;
        }
        reader.abort();
        result
    }

    async fn serve_native(
        &self,
        client: &NativeClient,
        commands: &mut mpsc::UnboundedReceiver<Command>,
        cancels: &mut mpsc::UnboundedReceiver<()>,
        queued: &mut VecDeque<PromptWork>,
        refreshing: bool,
    ) -> Result<WorkerExit, String> {
        // Legacy session IDs belong to other runtimes. Handoff seeds a fresh V2 session.
        let key = harness_session_key(&self.agent);
        // An empty prewarmed thread can still carry the previous endpoint's
        // default. Open a fresh worker before consuming the next queued prompt.
        let saved = if refreshing {
            None
        } else {
            resumable_session(&self.ctx.store, &self.task_id, &key).map_err(|e| e.to_string())?
        };
        let settings = self
            .ctx
            .store
            .config_values(&self.task_id, &self.agent)
            .map_err(|e| e.to_string())?;
        let mut configs = serde_json::Map::new();
        for (id, value) in settings {
            match id.as_str() {
                // The selected driver validates permission aliases and supported effort levels.
                "thought_level" | "mode" if value.is_string() => {
                    configs.insert(id, value);
                }
                "reasoning_effort" if self.agent == deepseek::ID => {
                    configs.entry("thought_level").or_insert(value);
                }
                _ => {}
            }
        }
        let (_, model) = self
            .ctx
            .store
            .model_source(&self.task_id, &self.agent)
            .map_err(|e| e.to_string())?;
        if let Some(model) = model {
            configs.insert("model".into(), json!(model));
        }
        let opened = tokio::time::timeout(
            Duration::from_secs(90),
            client.request(
                "session.open",
                json!({"taskId":self.task_id,"cwd":self.cwd,"sessionId":saved,"config":configs}),
            ),
        )
        .await
        .map_err(|_| "native runtime startup timed out".to_string())??;
        let session = opened["sessionId"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or("runtime returned no session ID")?;
        self.ctx
            .store
            .begin_session(
                &self.task_id,
                &key,
                session,
                saved.as_deref() != Some(session),
            )
            .map_err(|e| e.to_string())?;
        self.status("ready", None);
        loop {
            let cmd = if let Some(job) = queued.pop_front() {
                Some(Command::Prompt(job))
            } else {
                commands.recv().await
            };
            let Some(cmd) = cmd else {
                return Ok(WorkerExit::Closed);
            };
            match cmd {
                Command::RefreshDraft => return Ok(WorkerExit::RefreshDraft),
                Command::Invoke {
                    command,
                    arguments,
                    reply,
                } => {
                    if let Some(invoke) =
                        self.start_native_command(client, command, arguments, reply)
                    {
                        invoke.await;
                    }
                }
                Command::Prompt(work) => {
                    let Some(job) = self.start_work(work) else {
                        continue;
                    };
                    while cancels.try_recv().is_ok() {}
                    let input = match self.build_prompt_for(&job, &key) {
                        Ok(input) => input,
                        Err(error) => {
                            self.finish(self.new_live(job.assistant_message_id), Err(error));
                            continue;
                        }
                    };
                    let mut refresh = false;
                    let mut live = Live::new(job.assistant_message_id.clone());
                    live.cursor_agent = Some(key.clone());
                    *self.live.lock().unwrap() = Some(live);
                    let prompt = client.request("turn.start", json!({"input":input}));
                    tokio::pin!(prompt);
                    let mut cancel_deadline: Option<tokio::time::Instant> = None;
                    let mut pending_settings = VecDeque::new();
                    let result = loop {
                        tokio::select! {
                            result = &mut prompt => break result,
                            _ = async {
                                if let Some(setting) = pending_settings.front_mut() {
                                    setting.await;
                                }
                            }, if !pending_settings.is_empty() => {
                                pending_settings.pop_front();
                            },
                            Some(()) = cancels.recv() => {
                                if let Some(l) = self.live.lock().unwrap().as_mut() { l.cancelled = true; }
                                // Cancellation must not await a response on the prompt reader.
                                let _ = client.tx.send(json!({"method":"turn.cancel","params":{}}));
                                cancel_deadline.get_or_insert_with(|| tokio::time::Instant::now() + Duration::from_secs(15));
                            },
                            _ = async {
                                if let Some(deadline) = cancel_deadline { tokio::time::sleep_until(deadline).await; }
                                else { std::future::pending::<()>().await; }
                            } => return Err("native runtime did not acknowledge cancellation; session closed".into()),
                            cmd = commands.recv() => match cmd {
                                Some(Command::Prompt(job)) => queued.push_back(job),
                                Some(Command::Invoke { reply, .. }) => {
                                    let _ = reply.send(Err("COMMAND_UNAVAILABLE_WHILE_RUNNING".into()));
                                }
                                Some(Command::Steer { assistant_message_id, text, reply }) => {
                                    if assistant_message_id != job.assistant_message_id || cancel_deadline.is_some() {
                                        let _ = reply.send(Err("STEER_UNAVAILABLE".into()));
                                    } else if !reply.is_closed() {
                                        // Dispatch in FIFO order before a later turn.start, without
                                        // holding up cancellation or the active prompt's reader.
                                        client.dispatch("turn.steer", json!({"text":text}), reply);
                                    }
                                }
                                Some(Command::SetConfig { config_id, value, reply }) => {
                                    if let Some(setting) = self.start_native_config(client, config_id, value, reply) {
                                        pending_settings.push_back(Box::pin(setting));
                                    }
                                }
                                Some(Command::RefreshDraft) => refresh = true,
                                Some(Command::Announce) => { self.status("ready",None); self.emit_config(); },
                                None => return Err("task closed".into()),
                            }
                        }
                    };
                    if let Some(mut live) = self.live.lock().unwrap().take() {
                        let mut outcome = result.and_then(|v| {
                            serde_json::from_value::<PromptResponse>(v).map_err(|e| e.to_string())
                        });
                        let mut checkpoint = None;
                        if let Ok(response) = &mut outcome {
                            if let Some(meta) = &mut response.meta {
                                let received = meta.remove("checkpointId").and_then(|id| {
                                    id.as_str()
                                        .filter(|s| !s.is_empty() && s.len() <= 128)
                                        .map(str::to_owned)
                                });
                                if response.stop_reason != StopReason::Cancelled {
                                    checkpoint = received;
                                }
                                if meta.is_empty() {
                                    response.meta = None;
                                }
                            }
                            if response.stop_reason != StopReason::Cancelled
                                && checkpoint.is_none()
                                && self.ctx.agents.managed_clis.is_some()
                            {
                                let error = "RUNTIME_CHECKPOINT_INVALID".to_owned();
                                self.finish(live, Err(error.clone()));
                                return Err(error);
                            }
                        }
                        live.checkpoint_id = checkpoint.clone();
                        if !self.finish(live, outcome) {
                            return Err("RUNTIME_CHECKPOINT_SAVE_FAILED".into());
                        }
                        if let Some(id) = checkpoint {
                            client
                                .tx
                                .send(
                                    json!({"method":"session.commit","params":{"checkpointId":id}}),
                                )
                                .map_err(|_| "native runtime exited".to_owned())?;
                        }
                    }
                    // Commit settings in request order before starting a queued turn.
                    while let Some(setting) = pending_settings.pop_front() {
                        setting.await;
                    }
                    if refresh {
                        return Ok(WorkerExit::RefreshDraft);
                    }
                }
                Command::Steer { reply, .. } => {
                    let _ = reply.send(Err("STEER_UNAVAILABLE".into()));
                }
                Command::SetConfig {
                    config_id,
                    value,
                    reply,
                } => {
                    if let Some(setting) = self.start_native_config(client, config_id, value, reply)
                    {
                        setting.await;
                    }
                }
                Command::Announce => {
                    self.status("ready", None);
                    self.emit_config();
                }
            }
        }
    }

    fn start_native_config<'a>(
        &'a self,
        client: &'a NativeClient,
        config_id: String,
        value: Value,
        mut reply: oneshot::Sender<Result<(), String>>,
    ) -> Option<impl std::future::Future<Output = ()> + 'a> {
        if reply.is_closed() {
            return None;
        }
        if config_id == "model" && value.as_str().is_none_or(str::is_empty) {
            let _ = reply.send(Err("MODEL_PROVIDER_MODEL_MISSING".into()));
            return None;
        }
        let (response, answer) = oneshot::channel();
        // Dispatch before awaiting so the worker receives the control requests in order.
        let request_id = client.dispatch(
            "session.configure",
            json!({"id":config_id,"value":value}),
            response,
        );
        let answer = tokio::time::timeout(Duration::from_secs(25), answer);
        Some(async move {
            let result = tokio::select! {
                biased;
                _ = reply.closed() => None,
                response = answer => Some(match response {
                    Ok(Ok(value)) => value.map(|_| ()),
                    Ok(Err(_)) => Err("native runtime exited".into()),
                    Err(_) => Err("native runtime configuration timed out".into()),
                }),
            };
            client.pending.lock().unwrap().remove(&request_id);
            let Some(mut result) = result else { return };
            if reply.is_closed() {
                return;
            }
            if result.is_ok() {
                let store = &self.ctx.store;
                let persisted = match (config_id.as_str(), value.as_str()) {
                    ("model", Some(model)) => {
                        store.set_harness_model(&self.task_id, &self.agent, model)
                    }
                    _ => store.set_config_value(&self.task_id, &self.agent, &config_id, &value),
                };
                if let Err(error) = persisted {
                    warn!("persist config value: {error:#}");
                    result = Err("MODEL_PROVIDER_SAVE_FAILED".into());
                }
            }
            let _ = reply.send(result);
        })
    }

    fn start_native_command<'a>(
        &'a self,
        client: &'a NativeClient,
        command: String,
        arguments: String,
        mut reply: oneshot::Sender<Result<(), String>>,
    ) -> Option<impl std::future::Future<Output = ()> + 'a> {
        if reply.is_closed() {
            return None;
        }
        let (response, answer) = oneshot::channel();
        let request_id = client.dispatch(
            "turn.command",
            json!({"command":command,"arguments":arguments}),
            response,
        );
        let answer = tokio::time::timeout(Duration::from_secs(300), answer);
        Some(async move {
            let result = tokio::select! {
                biased;
                _ = reply.closed() => None,
                response = answer => Some(match response {
                    Ok(Ok(Ok(_))) => Ok(()),
                    Ok(Ok(Err(error))) => Err(error),
                    Ok(Err(_)) => Err("native runtime exited".into()),
                    Err(_) => Err("native runtime command timed out".into()),
                }),
            };
            client.pending.lock().unwrap().remove(&request_id);
            let Some(result) = result else { return };
            let _ = reply.send(result);
        })
    }

    fn on_native(&self, method: &str, p: Value) {
        match method {
            "runtime.config" => {
                if let Ok(config) = serde_json::from_value(p["options"].clone()) {
                    self.lock_options().config = config;
                    self.emit_config();
                }
            }
            "runtime.part" => {
                let Ok(part) = serde_json::from_value::<Part>(p["part"].clone()) else {
                    self.store_event("runtime.invalid_part", p);
                    return;
                };
                let mut guard = self.live.lock().unwrap();
                if let Some(live) = guard.as_mut() {
                    let key = p["key"].as_str().unwrap_or("").to_string();
                    let index = if let Some(index) = live.tools.get(&key).copied() {
                        live.parts[index] = part;
                        index
                    } else {
                        let i = live.parts.len();
                        live.parts.push(part);
                        live.tools.insert(key, i);
                        i
                    };
                    self.changed(live, index);
                } else {
                    drop(guard);
                    self.store_event("runtime.part", p);
                }
            }
            "runtime.event" => {
                let kind = p["type"].as_str().unwrap_or("provider.unknown");
                if matches!(
                    kind,
                    "available_commands_update" | "session.capabilities" | "session.skills"
                ) {
                    self.store_event(kind, p["data"].clone());
                    return;
                }
                // Append raw envelopes to the event log; never copy every token envelope
                // into the Message JSON (quadratic writes on long messages).
                if kind == "provider.raw" {
                    if let Err(e) =
                        self.ctx
                            .store
                            .insert_event(&self.task_id, &self.agent, kind, p.clone())
                    {
                        warn!("persist runtime event: {e:#}");
                    }
                } else {
                    let mut guard = self.live.lock().unwrap();
                    if let Some(live) = guard.as_mut() {
                        let events = if kind == "_claude/sdkMessage" {
                            crate::artifacts::from_adapter_event(kind, &p["data"], &live.parts)
                        } else {
                            vec![]
                        };
                        let index = live.event(kind.into(), p["data"].clone());
                        self.changed(live, index);
                        for (kind, data) in events {
                            let index = live.event(kind, data);
                            self.changed(live, index);
                        }
                    } else {
                        drop(guard);
                        self.store_event(kind, p["data"].clone());
                    }
                }
            }
            _ => self.store_event(method, p),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(client: &NativeClient, request: &Value, result: Result<Value, String>) {
        client
            .pending
            .lock()
            .unwrap()
            .remove(request["id"].as_str().unwrap())
            .unwrap()
            .send(result)
            .unwrap();
    }

    #[tokio::test]
    async fn native_settings_apply_during_a_turn_and_finish_before_the_next_prompt() {
        let (out, mut notices) = mpsc::unbounded_channel();
        let ctx = Arc::new(Ctx {
            store: Store::in_memory().unwrap(),
            out: crate::rpc::Outbound(out),
            agents: AgentPool::default(),
            projectless_dir: String::new(),
            permissions: Mutex::default(),
            elicitations: Mutex::default(),
        });
        let task = ctx
            .store
            .create_task(None, "Settings during a turn")
            .unwrap();
        ctx.store
            .set_config_value(&task.id, "codex", "mode", &json!("full-access"))
            .unwrap();
        let prompt = |text: &str| {
            let turn = ctx
                .store
                .append_turn(
                    &task.id,
                    "codex",
                    &[Part::Text {
                        text: text.into(),
                        meta: None,
                        message_id: None,
                    }],
                    None,
                )
                .unwrap()
                .unwrap();
            Command::Prompt(PromptWork::Sent(Job {
                user_message_id: turn.user_message_id,
                assistant_message_id: turn.assistant_message_id,
            }))
        };
        let conn = Connection {
            generation: 1,
            ctx: ctx.clone(),
            task_id: task.id.clone(),
            agent: "codex".into(),
            cwd: String::new(),
            live: Arc::default(),
            options: Arc::default(),
            loading: Arc::default(),
        };
        let (wire, mut requests) = mpsc::unbounded_channel();
        let (_closed, closed) = tokio::sync::watch::channel(false);
        let client = NativeClient {
            tx: wire,
            pending: Arc::default(),
            closed,
        };
        let (commands, mut incoming) = mpsc::unbounded_channel();
        let (cancel, mut cancels) = mpsc::unbounded_channel();
        ctx.agents.handles.lock().unwrap().insert(
            (task.id.clone(), "codex".into()),
            Handle {
                generation: conn.generation,
                task_id: task.id.clone(),
                commands: commands.clone(),
                cancel: cancel.clone(),
            },
        );
        let mut queued = VecDeque::new();
        let simulation = async {
            let config = |id: &str, value: &str| {
                let (reply, result) = oneshot::channel();
                commands
                    .send(Command::SetConfig {
                        config_id: id.into(),
                        value: json!(value),
                        reply,
                    })
                    .unwrap();
                result
            };
            let choices = || ctx.store.config_values(&task.id, "codex").unwrap();
            let opened = requests.recv().await.unwrap();
            assert_eq!(opened["method"], "session.open");
            assert_eq!(opened["params"]["config"], json!({"mode":"full-access"}));
            answer(&client, &opened, Ok(json!({"sessionId":"conversation"})));
            commands.send(prompt("first turn")).unwrap();
            let first = requests.recv().await.unwrap();
            assert_eq!(first["method"], "turn.start");

            let mut model = config("model", "alternate");
            let change = tokio::select! {
                change = requests.recv() => change.unwrap(),
                result = &mut model => panic!("Live model change was not forwarded: {result:?}"),
            };
            assert_eq!(change["method"], "session.configure");
            assert_eq!(change["params"], json!({"id":"model","value":"alternate"}));
            answer(&client, &change, Ok(json!({})));
            assert_eq!(model.await.unwrap(), Ok(()));
            assert_eq!(
                ctx.store
                    .model_source(&task.id, "codex")
                    .unwrap()
                    .1
                    .as_deref(),
                Some("alternate")
            );
            assert!(conn.live.lock().unwrap().is_some());
            let usage = json!({
                "model": "original", "usedTokens": 52_000, "modelContextWindow": 200_000,
                "request": true, "measurementMethod": "provider",
                "breakdown": { "inputTokens": 40_000, "cachedInputTokens": 10_000, "outputTokens": 12_000 }
            });
            conn.on_native(
                "runtime.event",
                json!({ "type": "context.usage", "data": usage }),
            );
            loop {
                let event: Value = serde_json::from_str(&notices.recv().await.unwrap()).unwrap();
                if event["method"] == "chat.update" {
                    assert_eq!(event["params"]["part"]["kind"], "context.usage");
                    assert_eq!(event["params"]["part"]["data"], usage);
                    break;
                }
            }
            let history = ctx.store.list_messages(&task.id).unwrap();
            let expected = Part::Event {
                kind: "context.usage".into(),
                data: usage,
            };
            assert!(history.iter().any(|message| message.parts.contains(&expected)));

            drop(config("mode", "full-access"));
            let rejected = config("mode", "read-only");
            let mode = requests.recv().await.unwrap();
            assert_eq!(mode["params"], json!({"id":"mode","value":"read-only"}));
            answer(&client, &mode, Err("provider rejected the mode".into()));
            assert!(rejected.await.unwrap().is_err());
            assert!(choices().contains(&("mode".into(), json!("full-access"))));

            let earlier = config("thought_level", "high");
            let later = config("thought_level", "low");
            let high = requests.recv().await.unwrap();
            let low = requests.recv().await.unwrap();
            assert_eq!(high["params"], json!({"id":"thought_level","value":"high"}));
            assert_eq!(low["params"], json!({"id":"thought_level","value":"low"}));

            // A settings request waiting for its provider still leaves cancellation available.
            cancel.send(()).unwrap();
            assert_eq!(requests.recv().await.unwrap()["method"], "turn.cancel");
            commands.send(prompt("next turn")).unwrap();
            commands.send(Command::Announce).unwrap();
            while !notices.recv().await.unwrap().contains("agent.config") {}
            answer(&client, &low, Ok(json!({})));
            answer(&client, &first, Ok(json!({"stopReason":"cancelled"})));
            while !notices.recv().await.unwrap().contains("chat.done") {}
            assert!(
                requests.try_recv().is_err(),
                "a prompt overtook pending settings"
            );
            assert!(!choices().iter().any(|(id, _)| id == "thought_level"));

            answer(&client, &high, Ok(json!({})));
            assert_eq!(earlier.await.unwrap(), Ok(()));
            assert_eq!(later.await.unwrap(), Ok(()));
            let next = requests.recv().await.unwrap();
            assert_eq!(next["method"], "turn.start");
            assert!(choices().contains(&("thought_level".into(), json!("low"))));
            // Cancellation can arrive after the worker has durably staged the successful
            // result. The completion receipt must still advance the cursor and checkpoint.
            cancel.send(()).unwrap();
            assert_eq!(requests.recv().await.unwrap()["method"], "turn.cancel");
            answer(
                &client,
                &next,
                Ok(json!({"stopReason":"end_turn", "_meta":{"checkpointId":"next-checkpoint"}})),
            );
            assert_eq!(
                requests.recv().await.unwrap(),
                json!({"method":"session.commit","params":{"checkpointId":"next-checkpoint"}})
            );
            let key = harness_session_key("codex");
            assert_eq!(ctx.store.cursor(&task.id, &key).unwrap(), 3);
            assert_eq!(
                ctx.store.session_id(&task.id, &key).unwrap().as_deref(),
                Some("next-checkpoint")
            );
            loop {
                let notice: Value = serde_json::from_str(&notices.recv().await.unwrap()).unwrap();
                if notice["method"] == "chat.done" {
                    assert_eq!(notice["params"]["status"], "done");
                    assert!(notice["params"].get("_meta").is_none());
                    break;
                }
            }
            ctx.agents.handles.lock().unwrap().clear();
            drop(commands);
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(
                conn.serve_native(&client, &mut incoming, &mut cancels, &mut queued, false),
                simulation
            )
        })
        .await
        .expect("native worker and fixture stopped responding");
        assert!(matches!(result, Ok(WorkerExit::Closed)));
    }

    #[test]
    fn managed_clis_scope_the_selection_to_the_matching_worker() {
        let spec: RuntimeSpec = serde_json::from_value(json!({
            "command": "electron", "args": ["worker.js"],
            "env": {"KEEP":"yes", "LINKSENSE_CODEX_BIN":"old", "LINKSENSE_CLAUDE_BIN":"old"}
        }))
        .unwrap();
        let exe = std::env::current_exe().unwrap();
        for (agent, selected, other) in [
            ("codex", "LINKSENSE_CODEX_BIN", "LINKSENSE_CLAUDE_BIN"),
            ("claude", "LINKSENSE_CLAUDE_BIN", "LINKSENSE_CODEX_BIN"),
        ] {
            let cmd = spec.worker_command(agent, Some(&exe)).unwrap();
            let worker = cmd.as_std();
            assert_eq!(worker.get_program(), "electron");
            assert!(worker.get_args().eq(["worker.js"]));
            let env: HashMap<_, _> = worker
                .get_envs()
                .map(|(key, val)| (key.to_str().unwrap(), val))
                .collect();
            assert_eq!(env[selected], Some(exe.as_os_str()));
            assert_eq!(env[other], None);
            assert_eq!(env["KEEP"].unwrap(), "yes");
        }
        let legacy = spec.worker_command("codex", None).unwrap();
        assert!(legacy
            .as_std()
            .get_envs()
            .any(|(key, val)| key == "LINKSENSE_CODEX_BIN" && val.unwrap() == "old"));
        for agent in [PI_ID, deepseek::ID, "ai-sdk"] {
            let cmd = spec.worker_command(agent, None).unwrap();
            let env: HashMap<_, _> = cmd.as_std().get_envs().collect();
            assert!(env
                .iter()
                .all(|(key, value)| !key.to_string_lossy().ends_with("_BIN") || value.is_none()));
            assert!(spec.worker_command(agent, Some(&exe)).is_err());
        }
    }

    #[test]
    fn v2_workers_resume_only_from_a_completed_turn() {
        let store = Store::in_memory().unwrap();
        for s in SPECS {
            let task = store.create_task(None, "Draft").unwrap();
            let key = harness_session_key(s.id);
            store.begin_session(&task.id, s.id, "legacy", true).unwrap();
            store.set_cursor(&task.id, s.id, 1).unwrap();
            store
                .begin_session(&task.id, &key, "prewarmed", true)
                .unwrap();
            store.append_turn(&task.id, s.id, &[], None).unwrap();
            assert_eq!(resumable_session(&store, &task.id, &key).unwrap(), None);
            store.set_cursor(&task.id, &key, 1).unwrap();
            assert_eq!(
                resumable_session(&store, &task.id, &key)
                    .unwrap()
                    .as_deref(),
                Some("prewarmed")
            );
        }
    }
}
