//! The DSH process owns authentication. Only its account group can serve this
//! source. The shipped ACP profile can otherwise default to the paid API.
use super::*;
use agent_client_protocol::schema::v1::ResumeSessionRequest;

pub(super) const ID: &str = "dsh";
pub(super) const SIGN_IN: &str = "DSH_ACCOUNT_REQUIRED";
pub(super) const UNAVAILABLE: &str = "DSH_UNAVAILABLE";

fn unavailable() -> agent_client_protocol::Error {
    agent_client_protocol::Error::new(-32000, UNAVAILABLE)
}

// Model values are opaque ACP IDs. Never infer the route from the display
// name, a serialized ID or the mere presence of a current model.
fn restrict(options: &mut [SessionConfigOption], group: &str) -> AcpResult<Option<String>> {
    let missing = || {
        agent_client_protocol::Error::new(
            -32000,
            if group == "deepseek-account" {
                SIGN_IN
            } else {
                "MODEL_PROVIDER_INCOMPATIBLE"
            },
        )
    };
    let model = options
        .iter_mut()
        .find(|c| &*c.id.0 == "model")
        .ok_or_else(missing)?;
    let SessionConfigKind::Select(select) = &mut model.kind else {
        return Err(missing());
    };
    let SessionConfigSelectOptions::Grouped(groups) = &mut select.options else {
        return Err(missing());
    };
    groups.retain(|candidate| &*candidate.group.0 == group);
    let mut choices = groups.iter().flat_map(|g| &g.options);
    let first = choices.clone().next().ok_or_else(missing)?;
    Ok(
        (!choices.any(|item| item.value == select.current_value))
            .then(|| first.value.0.to_string()),
    )
}

pub(super) fn allowed(options: &[SessionConfigOption], group: &str, id: &str, value: &str) -> bool {
    let Some(option) = options.iter().find(|c| &*c.id.0 == id) else {
        return false;
    };
    let SessionConfigKind::Select(select) = &option.kind else {
        return false;
    };
    match (id, &select.options) {
        ("model", SessionConfigSelectOptions::Grouped(groups)) => groups
            .iter()
            .filter(|g| &*g.group.0 == group)
            .flat_map(|g| &g.options)
            .any(|item| &*item.value.0 == value),
        ("reasoning_effort", SessionConfigSelectOptions::Ungrouped(items)) => {
            items.iter().any(|item| &*item.value.0 == value)
        }
        _ => false,
    }
}

impl Connection {
    pub(super) fn dsh_model_group(&self) -> String {
        match self.ctx.store.resolved_model_provider(&self.task_id, ID) {
            Ok(Some(provider)) if !provider.is_empty() => format!("linksense-{provider}"),
            Ok(_) => "deepseek-account".into(),
            Err(_) => String::new(),
        }
    }

    pub(super) fn dsh_source_error(&self) -> &'static str {
        if self.dsh_model_group() == "deepseek-account" {
            SIGN_IN
        } else {
            "MODEL_PROVIDER_INCOMPATIBLE"
        }
    }

    pub(super) fn set_account_options(
        &self,
        mut options: Vec<SessionConfigOption>,
    ) -> AcpResult<()> {
        if !matches!(restrict(&mut options, &self.dsh_model_group()), Ok(None)) {
            let mut current = self.lock_options();
            current.config.clear();
            current.account_lost.notify_one();
            return Err(agent_client_protocol::Error::new(
                -32000,
                self.dsh_source_error(),
            ));
        }
        options.retain(|option| matches!(&*option.id.0, "model" | "reasoning_effort"));
        self.lock_options().set(Some(options), None);
        Ok(())
    }

    pub(super) async fn open_account(
        &self,
        connection: &ConnectionTo<Agent>,
        can_resume: bool,
    ) -> AcpResult<SessionId> {
        let store = &self.ctx.store;
        let saved = store
            .session_id(&self.task_id, ID)
            .map_err(|_| unavailable())?;
        let fresh = saved.is_none();
        let (id, mut options) = if let Some(saved) = saved {
            if !can_resume {
                return Err(unavailable());
            }
            let id = SessionId::new(saved);
            let response = connection
                .send_request(ResumeSessionRequest::new(id.clone(), self.cwd.clone()))
                .block_task()
                .await
                .map_err(|_| unavailable())?;
            (id, response.config_options.unwrap_or_default())
        } else {
            let response = connection
                .send_request(NewSessionRequest::new(self.cwd.clone()))
                .block_task()
                .await
                .map_err(|_| unavailable())?;
            (
                response.session_id,
                response.config_options.unwrap_or_default(),
            )
        };
        if let Some(initial) = restrict(&mut options, &self.dsh_model_group())? {
            // A resumed session must not be silently switched to another model.
            if !fresh {
                return Err(unavailable());
            }
            let selected = connection
                .send_request(SetSessionConfigOptionRequest::new(
                    id.clone(),
                    SessionConfigId::new("model"),
                    initial.as_str(),
                ))
                .block_task()
                .await
                .map_err(|_| unavailable())?;
            options = selected.config_options;
        }
        self.set_account_options(options)?;
        store
            .begin_session(&self.task_id, ID, &id.0, fresh)
            .map_err(|_| unavailable())?;
        self.emit_config();
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn options(current: &str) -> Vec<SessionConfigOption> {
        serde_json::from_value(json!([{
            "id":"model", "name":"Model", "category":"model", "type":"select",
            "currentValue":current,
            "options":[
                {"group":"deepseek-official", "name":"API", "options":[{"value":"billed","name":"Flash"}]},
                {"group":"deepseek-account", "name":"Account", "options":[
                    {"value":"first","name":"Flash"},{"value":"second","name":"Pro"}
                ]}
            ]
        }])).unwrap()
    }

    #[test]
    fn account_choices_never_include_the_api_or_depend_on_display_names() {
        let mut all = options("billed");
        assert_eq!(
            restrict(&mut all, "deepseek-account").unwrap().as_deref(),
            Some("first")
        );
        assert!(!allowed(&all, "deepseek-account", "model", "billed"));
        assert!(allowed(&all, "deepseek-account", "model", "second"));
        assert!(!allowed(&all, "deepseek-account", "model", "unknown"));
        assert!(!allowed(&all, "deepseek-account", "any", "first"));
        assert!(restrict(&mut options("second"), "deepseek-account")
            .unwrap()
            .is_none());
        assert_eq!(
            super::super::config_option_json(&all[0])["options"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn signed_out_or_ungrouped_options_are_not_account_authorization() {
        assert!(restrict(&mut [], "deepseek-account").is_err());
        let mut values = options("billed");
        if let SessionConfigKind::Select(select) = &mut values[0].kind {
            if let SessionConfigSelectOptions::Grouped(groups) = &mut select.options {
                groups.truncate(1);
            }
        }
        assert!(restrict(&mut values, "deepseek-account").is_err());
        let mut plain = serde_json::from_value::<Vec<SessionConfigOption>>(json!([{
            "id":"model","name":"Model","type":"select","currentValue":"first",
            "options":[{"value":"first","name":"deepseek-account"}]
        }]))
        .unwrap();
        assert!(restrict(&mut plain, "deepseek-account").is_err());
    }
}
