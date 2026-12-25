//! Completed structured file edits and openable outputs, distinct from Artifacts.
use crate::store::Part;
use serde::Serialize;
use serde_json::{json, Value};

const MAX_PREVIEW_BYTES: usize = 512 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Change<'a> {
    path: &'a str,
    operation: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous_path: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    before: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    after: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    diff: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hunks: Option<&'a [Value]>,
}

impl<'a> Change<'a> {
    fn new(path: &'a str, operation: &'static str) -> Self {
        Self {
            path,
            operation,
            previous_path: None,
            before: None,
            after: None,
            diff: None,
            hunks: None,
        }
    }

    fn versions(&mut self, before: Option<&'a str>, after: Option<&'a str>, remaining: &mut usize) {
        if let (Some(before), Some(after)) = (before, after) {
            let size = before.len() + after.len();
            if size <= *remaining && !before.contains('\0') && !after.contains('\0') {
                self.before = Some(before);
                self.after = Some(after);
                *remaining -= size;
            }
        }
    }
}

fn change_path(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|path| !path.is_empty() && !path.contains('\0'))
}

fn bounded_text<'a>(text: &'a str, remaining: &mut usize) -> Option<&'a str> {
    if text.len() > *remaining || text.contains('\0') {
        return None;
    }
    *remaining -= text.len();
    Some(text)
}

fn codex_change<'a>(value: &'a Value, remaining: &mut usize) -> Option<Change<'a>> {
    let path = change_path(&value["path"])?;
    let renamed = change_path(&value["kind"]["movePath"]).filter(|target| *target != path);
    let operation = match value["kind"]["type"].as_str()? {
        "add" => "add",
        "delete" => "delete",
        "update" if renamed.is_some() => "rename",
        "update" => "update",
        _ => return None,
    };
    let mut change = Change::new(renamed.unwrap_or(path), operation);
    change.previous_path = renamed.map(|_| path);
    if let Some(diff) = value["diff"].as_str() {
        match operation {
            "add" => change.after = bounded_text(diff, remaining),
            // Extended history may omit the old contents of a deleted file.
            "delete" if !diff.is_empty() => change.before = bounded_text(diff, remaining),
            "update" | "rename" => {
                let patch = renamed
                    .and_then(|target| diff.strip_suffix(&format!("\n\nMoved to: {target}")))
                    .unwrap_or(diff);
                change.diff = bounded_text(patch, remaining);
            }
            _ => {}
        }
    }
    Some(change)
}

fn claude_change<'a>(
    tool: &str,
    path: &'a str,
    result: Option<&'a Value>,
    remaining: &mut usize,
) -> Change<'a> {
    let mut change = Change::new(path, if tool == "Edit" { "update" } else { "write" });
    let Some(result) = result.filter(|result| result["filePath"].as_str() == Some(path)) else {
        return change;
    };
    if tool == "Write" {
        match result["type"].as_str() {
            Some("create") => change.operation = "add",
            Some("update") => change.operation = "update",
            _ => return change,
        }
    }
    // The SDK supplies actual hunks (and positions after user edits), not just the proposed replacement text.
    if let Some(hunks) = result["structuredPatch"]
        .as_array()
        .filter(|hunks| !hunks.is_empty())
    {
        let size = serde_json::to_vec(hunks).map_or(usize::MAX, |json| json.len());
        if size <= *remaining {
            change.hunks = Some(hunks);
            *remaining -= size;
        }
    } else if change.operation == "add" {
        change.after = result["content"]
            .as_str()
            .and_then(|text| bounded_text(text, remaining));
    } else if tool == "Write" {
        change.versions(
            result["originalFile"].as_str(),
            result["content"].as_str(),
            remaining,
        );
    }
    change
}

fn acp_change<'a>(value: &'a Value, remaining: &mut usize) -> Option<Change<'a>> {
    if value["type"] != "diff" {
        return None;
    }
    let path = change_path(&value["path"])?;
    let before = value["oldText"].as_str();
    match (before, value.get("newText")?) {
        (None, Value::String(after)) => {
            let mut change = Change::new(path, "add");
            change.after = bounded_text(after, remaining);
            Some(change)
        }
        (Some(before), Value::String(after)) => {
            let mut change = Change::new(path, "update");
            change.versions(Some(before), Some(after), remaining);
            Some(change)
        }
        (Some(before), Value::Null) => {
            let mut change = Change::new(path, "delete");
            change.before = bounded_text(before, remaining);
            Some(change)
        }
        _ => None,
    }
}

pub fn from_tool(part: &Part) -> Vec<Part> {
    let Part::ToolCall {
        id,
        kind,
        status,
        raw_output,
        raw_input,
        content,
        meta,
        ..
    } = part
    else {
        return Vec::new();
    };
    if status != "completed" || kind != "edit" {
        return Vec::new();
    }
    let mut remaining = MAX_PREVIEW_BYTES;
    // Codex App Server's typed FileChange item. Never infer a write from command text.
    let changes: Vec<_> =
        if let Some(output) = raw_output.as_ref().filter(|v| v["type"] == "fileChange") {
            if output["status"] != "completed" {
                return Vec::new();
            }
            output["changes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|change| codex_change(change, &mut remaining))
                .collect()
        } else if let Some(tool @ ("Write" | "Edit")) = meta
            .as_ref()
            .and_then(|m| m.get("claudeCode"))
            .and_then(|value| value.get("toolName"))
            .and_then(Value::as_str)
        {
            // Official Claude tool identity plus successful result, not its display title.
            raw_input
                .as_ref()
                .and_then(|v| change_path(&v["file_path"]))
                .into_iter()
                .map(|path| claude_change(tool, path, raw_output.as_ref(), &mut remaining))
                .collect()
        } else {
            content
                .iter()
                .flatten()
                .filter_map(|diff| acp_change(diff, &mut remaining))
                .collect()
        };
    if changes.is_empty() {
        return Vec::new();
    }
    let mut seen = std::collections::HashSet::new();
    let outputs: Vec<_> = changes
        .iter()
        .filter(|change| change.operation != "delete" && seen.insert(change.path))
        .map(|change| json!({"path":change.path}))
        .collect();
    let mut events = Vec::with_capacity(2);
    if !outputs.is_empty() {
        events.push(Part::Event {
            kind: "file.output".into(),
            data: json!({"schema_version":1,"tool_call_id":id,"files":outputs}),
        });
    }
    events.push(Part::Event {
        kind: "file.change".into(),
        data: json!({"schema_version":1,"tool_call_id":id,"files":changes}),
    });
    events
}

/// Backfill old terminal transcripts in memory only; preserve stored provider evidence.
pub fn enrich(parts: &mut Vec<Part>) {
    let derived: Vec<_> = parts.iter().flat_map(from_tool).collect();
    for event in derived {
        if !parts.contains(&event) {
            parts.push(event);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn call(extra: Value) -> Part {
        let mut value = json!({"type":"tool_call", "id":"write-1", "title":"anything", "kind":"edit", "status":"completed"});
        value
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn successful_codex_report_has_a_file_output_not_an_artifact() {
        let part = call(
            json!({"raw_output":{"type":"fileChange","status":"completed","changes":[
                {"path":"report.md","kind":{"type":"add"}},
                {"path":"old.md","kind":{"type":"delete"}},
                {"path":"before.md","kind":{"type":"update","movePath":"after.md"}}
            ]}}),
        );
        assert_eq!(
            serde_json::to_value(&from_tool(&part)[0]).unwrap(),
            json!({
                "type":"event","kind":"file.output","data":{"schema_version":1,"tool_call_id":"write-1","files":[{"path":"report.md"},{"path":"after.md"}]}
            })
        );
    }

    #[test]
    fn review_keeps_deleted_text_and_distinguishes_renames_from_writes() {
        let part = call(
            json!({"raw_output":{"type":"fileChange","status":"completed","changes":[
                {"path":"new.txt","kind":{"type":"add"},"diff":"+literal\n"},
                {"path":"old.txt","kind":{"type":"delete"},"diff":"deleted\n"},
                {"path":"old-name.ts","kind":{"type":"update","movePath":"new-name.ts"},"diff":"@@ -5 +5 @@\n-old\n+new\n\nMoved to: new-name.ts"}
            ]}}),
        );
        let mut parts = vec![part];
        enrich(&mut parts);
        assert_eq!(
            serde_json::to_value(&parts[2]).unwrap(),
            json!({"type":"event","kind":"file.change","data":{"schema_version":1,
            "tool_call_id":"write-1","files":[
                {"path":"new.txt","operation":"add","after":"+literal\n"},
                {"path":"old.txt","operation":"delete","before":"deleted\n"},
                {"path":"new-name.ts","operation":"rename","previousPath":"old-name.ts",
                 "diff":"@@ -5 +5 @@\n-old\n+new"}
            ]}})
        );
        enrich(&mut parts);
        assert_eq!(parts.len(), 3);
    }

    #[test]
    fn review_uses_the_confirmed_claude_result_only_when_its_path_matches() {
        let part = |actual| {
            call(json!({
                "_meta":{"claudeCode":{"toolName":"Edit"}},
                "raw_input":{"file_path":"file.md"},
                "raw_output":{"filePath":actual,"structuredPatch":[{
                    "oldStart":8,"oldLines":2,"newStart":8,"newLines":2,
                    "lines":["-old","+new"," context"]
                }]}
            }))
        };
        let mut parts = vec![part("file.md")];
        enrich(&mut parts);
        let review = serde_json::to_value(&parts[2]).unwrap();
        assert_eq!(review["data"]["files"][0]["hunks"][0]["oldStart"], 8);
        let mut unrelated = vec![part("unrelated.md")];
        enrich(&mut unrelated);
        assert_eq!(
            serde_json::to_value(&unrelated[2]).unwrap()["data"]["files"][0],
            json!({"path":"file.md","operation":"update"})
        );
    }

    #[test]
    fn non_claude_meta_without_claude_code_does_not_panic() {
        for part in [
            call(json!({
                "_meta":{"source":"ai-sdk"},
                "raw_input":{"path":"report.md","content":"# Report"},
                "raw_output":{"ok":true}
            })),
            call(json!({"_meta":{"claudeCode":null}})),
            call(json!({"_meta":{"claudeCode":{}}})),
            call(json!({"_meta":{"claudeCode":"Edit"}})),
        ] {
            let mut parts = vec![part];
            enrich(&mut parts);
            assert_eq!(parts.len(), 1);
        }
        assert!(!from_tool(&call(json!({
            "_meta":{"aiSdk":{"tool":"writeFile"}},
            "content":[{"type":"diff","path":"report.md","newText":"# Report"}]
        })))
        .is_empty());
    }

    #[test]
    fn claude_write_and_acp_diff_use_structured_fields_only() {
        assert!(!from_tool(&call(json!({"_meta":{"claudeCode":{"toolName":"Write"}},"raw_input":{"file_path":"report.md"}}))).is_empty());
        assert!(!from_tool(&call(
            json!({"content":[{"type":"diff","path":"report.md","newText":"# Report"}]})
        ))
        .is_empty());
        for extra in [
            json!({"title":"Write", "raw_input":{"file_path":"report.md"}}),
            json!({"raw_output":{"type":"fileChange","status":"failed","changes":[{"path":"report.md","kind":{"type":"add"}}]}}),
            json!({"status":"failed","content":[{"type":"diff","path":"report.md","newText":"x"}]}),
            json!({"status":"in_progress","content":[{"type":"diff","path":"report.md","newText":"x"}]}),
            json!({"content":[{"type":"diff","path":"report.md","newText":null}]}),
            json!({"kind":"execute","output":"Wrote report.md"}),
        ] {
            assert!(from_tool(&call(extra)).is_empty());
        }
    }

    #[test]
    fn backfill_preserves_original_parts_and_is_idempotent() {
        let original = call(
            json!({"_meta":{"claudeCode":{"toolName":"Write"}},"raw_input":{"file_path":"report.md"}}),
        );
        let mut parts = vec![original.clone()];
        enrich(&mut parts);
        enrich(&mut parts);
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0], original);
    }

    #[test]
    fn an_oversized_patch_preserves_the_file_without_inventing_counts() {
        let part = call(
            json!({"raw_output":{"type":"fileChange","status":"completed","changes":[
                {"path":"large.txt","kind":{"type":"add"},"diff":"x".repeat(MAX_PREVIEW_BYTES + 1)}
            ]}}),
        );
        assert_eq!(
            serde_json::to_value(&from_tool(&part)[1]).unwrap()["data"]["files"][0],
            json!({"path":"large.txt","operation":"add"})
        );
    }
}
