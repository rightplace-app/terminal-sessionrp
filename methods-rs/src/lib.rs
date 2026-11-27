//! Rust methods of `@rightplace/terminal-session` (profile portable-wasm-v1).
//! Ported from `src/methods/{health,getResourceContext}.ts`.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

type R = Result<Value, MethodError>;

const APPLET_ID: &str = "@rightplace/terminal-session";

rp_applet_guest::methods! {
    health => health,
    getResourceContext => get_resource_context,
}

fn health(ctx: &Ctx, _: Value) -> R {
    let applet = if ctx.applet_id.is_empty() { APPLET_ID.to_owned() } else { ctx.applet_id.clone() };
    Ok(json!({ "ok": true, "appletId": applet, "pid": 0, "nodeVersion": "unknown", "serverTs": rp_applet_guest::now_ms() as i64 }))
}

/// JS `String(n)` for a JSON number.
fn js_number(n: &serde_json::Number) -> String {
    match n.as_f64() {
        Some(f) if f.fract() == 0.0 && f.abs() < 1e21 => format!("{}", f as i64),
        Some(f) => format!("{f}"),
        None => n.to_string(),
    }
}

/// Template-literal text of a truthy `row.name`.
fn truthy_text(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) if n.as_f64() != Some(0.0) => Some(js_number(n)),
        Value::Bool(true) => Some("true".into()),
        _ => None,
    }
}

fn get_resource_context(ctx: &Ctx, params: Value) -> R {
    let resource_id = params
        .get("resourceId")
        .and_then(Value::as_str)
        .ok_or_else(|| MethodError::invalid("resourceId must be a string"))?;
    let mut lines: Vec<String> = vec!["# Terminal Session".into(), String::new(), format!("- **Resource:** `{resource_id}`")];

    if let Err(message) = describe(ctx, resource_id, &mut lines) {
        lines.push(String::new());
        lines.push(format!("_(Could not read terminal session config: {message})_"));
    }

    lines.push(String::new());
    Ok(json!({ "markdown": lines.join("\n") + "\n" }))
}

fn describe(ctx: &Ctx, resource_id: &str, lines: &mut Vec<String>) -> Result<(), String> {
    let row = ctx.op("resources.get", json!({ "id": resource_id })).map_err(|e| e.message)?;
    let row = row.as_object();

    let empty = Map::new();
    let mut cfg: Option<Value> = Some(Value::Object(empty));
    let config_json = row.and_then(|r| r.get("configJson"));
    let truthy_object = matches!(config_json, Some(Value::Object(_)) | Some(Value::Array(_)));
    if truthy_object {
        cfg = config_json.cloned();
    } else if let Some(Value::String(text)) = row.and_then(|r| r.get("config_json")) {
        cfg = Some(serde_json::from_str::<Value>(text).unwrap_or_else(|_| Value::Object(Map::new())));
    }
    // `cfg.cwd` on a parsed JSON `null` throws in the TS.
    let cfg = match cfg {
        Some(Value::Null) | None => return Err("Cannot read properties of null (reading 'cwd')".into()),
        Some(v) => v,
    };

    let string_at = |key: &str| cfg.get(key).and_then(Value::as_str).unwrap_or("").to_owned();
    let number_at = |key: &str| match cfg.get(key) {
        Some(Value::Number(n)) => Some(js_number(n)),
        _ => None,
    };
    let cwd = string_at("cwd");
    let shell = string_at("shell");

    if let Some(name) = truthy_text(row.and_then(|r| r.get("name"))) {
        lines.push(format!("- **Name:** {name}"));
    }
    lines.push(format!("- **Shell:** {}", if shell.is_empty() { "(default)" } else { &shell }));
    lines.push(format!("- **CWD:** {}", if cwd.is_empty() { "(project root)" } else { &cwd }));
    if let Some(n) = number_at("inputLimitMb") {
        lines.push(format!("- **Input history limit:** {n} MB"));
    }
    if let Some(n) = number_at("outputLimitMb") {
        lines.push(format!("- **Output history limit:** {n} MB"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    fn run(reply: Result<Value, (String, String)>) -> (String, Vec<(String, Value)>) {
        let seen = Rc::new(RefCell::new(Vec::new()));
        let sink = seen.clone();
        set_op_handler(move |name, params| {
            sink.borrow_mut().push((name.to_owned(), params.clone()));
            reply.clone()
        });
        let out = get_resource_context(&Ctx::default(), json!({ "resourceId": "r1" })).unwrap();
        let calls = seen.borrow().clone();
        (out["markdown"].as_str().unwrap().to_owned(), calls)
    }

    #[test]
    fn every_declared_method_is_exported() {
        let manifest: Value = serde_json::from_str(include_str!("../../applet.json")).unwrap();
        let mut declared: Vec<String> = manifest["methods"].as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap().trim_start_matches("@rightplace/terminal-session.").to_owned()).collect();
        let mut exported: Vec<String> = RP_METHOD_VERBS.iter().map(|v| (*v).to_owned()).collect();
        declared.sort();
        exported.sort();
        assert_eq!(declared, exported);
    }

    #[test]
    fn health_shape() {
        let out = health(&Ctx::default(), json!({})).unwrap();
        assert_eq!(out["ok"], true);
        assert_eq!(out["appletId"], APPLET_ID);
    }

    #[test]
    fn real_row_shape_has_string_config_json_so_only_name_shows() {
        let (md, calls) = run(Ok(json!({ "id": "r1", "name": "Dev shell", "configJson": "{\"cwd\":\"/x\"}" })));
        assert_eq!(calls, vec![("resources.get".to_owned(), json!({ "id": "r1" }))]);
        assert_eq!(md, "# Terminal Session\n\n- **Resource:** `r1`\n- **Name:** Dev shell\n- **Shell:** (default)\n- **CWD:** (project root)\n\n");
    }

    #[test]
    fn object_config_json_and_snake_case_string() {
        let (md, _) = run(Ok(json!({ "name": "A", "configJson": { "cwd": "/p", "shell": "zsh", "inputLimitMb": 2, "outputLimitMb": 5.5 } })));
        assert_eq!(md, "# Terminal Session\n\n- **Resource:** `r1`\n- **Name:** A\n- **Shell:** zsh\n- **CWD:** /p\n- **Input history limit:** 2 MB\n- **Output history limit:** 5.5 MB\n\n");
        let (md, _) = run(Ok(json!({ "config_json": "{\"cwd\":\"/q\",\"inputLimitMb\":3}" })));
        assert!(md.contains("- **CWD:** /q\n- **Input history limit:** 3 MB\n"));
        let (md, _) = run(Ok(json!({ "config_json": "not json" })));
        assert!(md.contains("- **Shell:** (default)"));
    }

    #[test]
    fn null_row_and_errors() {
        let (md, _) = run(Ok(Value::Null));
        assert_eq!(md, "# Terminal Session\n\n- **Resource:** `r1`\n- **Shell:** (default)\n- **CWD:** (project root)\n\n");
        let (md, _) = run(Err(("host_error".into(), "boom".into())));
        assert_eq!(md, "# Terminal Session\n\n- **Resource:** `r1`\n\n_(Could not read terminal session config: boom)_\n\n");
        let (md, _) = run(Ok(json!({ "config_json": "null" })));
        assert!(md.ends_with("\n_(Could not read terminal session config: Cannot read properties of null (reading 'cwd'))_\n\n"));
    }
}
