//! DSH exposes additional account groups. Only the injected provider can serve this task.
use super::*;
use agent_client_protocol::schema::v1::ResumeSessionRequest;

pub(super) const ID: &str = "dsh";
pub(super) const INCOMPATIBLE: &str = "MODEL_PROVIDER_INCOMPATIBLE";
pub(super) const UNAVAILABLE: &str = "DSH_UNAVAILABLE";

fn unavailable() -> agent_client_protocol::Error {
    agent_client_protocol::Error::new(-32000, UNAVAILABLE)
}

// Model values are opaque ACP IDs. Never infer the route from the display
// name, a serialized ID or the mere presence of a current model.
fn restrict(options: &mut [SessionConfigOption], group: &str) -> AcpResult<Option<String>> {
    let missing = || agent_client_protocol::Error::new(-32000, INCOMPATIBLE);
    if group.is_empty() {
        return Err(missing());
    }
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
            _ => String::new(),
        }
    }

    pub(super) fn set_dsh_options(&self, mut options: Vec<SessionConfigOption>) -> AcpResult<()> {
        if !matches!(restrict(&mut options, &self.dsh_model_group()), Ok(None)) {
            let mut current = self.lock_options();
            current.config.clear();
            current.provider_lost.notify_one();
            return Err(agent_client_protocol::Error::new(-32000, INCOMPATIBLE));
        }
        options.retain(|option| matches!(&*option.id.0, "model" | "reasoning_effort"));
        self.lock_options().set(Some(options), None);
        Ok(())
    }

    pub(super) async fn open_dsh_session(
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
        self.set_dsh_options(options)?;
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
                {"group":"deepseek-account", "name":"Account", "options":[{"value":"personal","name":"Flash"}]},
                {"group":"linksense-team", "name":"Team", "options":[
                    {"value":"first","name":"Flash"},{"value":"second","name":"Pro"}
                ]}
            ]
        }])).unwrap()
    }

    #[test]
    fn provider_choices_exclude_account_and_api_groups_even_with_matching_names() {
        let mut all = options("billed");
        assert_eq!(
            restrict(&mut all, "linksense-team").unwrap().as_deref(),
            Some("first")
        );
        assert!(!allowed(&all, "linksense-team", "model", "billed"));
        assert!(!allowed(&all, "linksense-team", "model", "personal"));
        assert!(allowed(&all, "linksense-team", "model", "second"));
        assert!(!allowed(&all, "linksense-team", "model", "unknown"));
        assert!(!allowed(&all, "linksense-team", "any", "first"));
        assert!(restrict(&mut options("second"), "linksense-team")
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
    fn missing_or_ungrouped_options_do_not_authorize_a_provider() {
        assert!(restrict(&mut [], "linksense-team").is_err());
        let mut values = options("billed");
        if let SessionConfigKind::Select(select) = &mut values[0].kind {
            if let SessionConfigSelectOptions::Grouped(groups) = &mut select.options {
                groups.truncate(2);
            }
        }
        assert!(restrict(&mut values, "linksense-team").is_err());
        let mut plain = serde_json::from_value::<Vec<SessionConfigOption>>(json!([{
            "id":"model","name":"Model","type":"select","currentValue":"first",
            "options":[{"value":"first","name":"linksense-team"}]
        }]))
        .unwrap();
        assert!(restrict(&mut plain, "linksense-team").is_err());
    }
}
