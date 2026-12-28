use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::env;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
struct Categories { approvals: bool, questions: bool, safety: bool, audit: bool }
impl Default for Categories { fn default() -> Self { Self { approvals: true, questions: true, safety: true, audit: true } } }
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
struct SafeActions { diagnostics: bool, #[serde(rename = "recommendedAnswers")] recommended_answers: bool, #[serde(rename = "safeApprovals")] safe_approvals: bool }
impl Default for SafeActions { fn default() -> Self { Self { diagnostics: true, recommended_answers: false, safe_approvals: false } } }
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
struct AuditorConfig { mode: String, power: bool, #[serde(rename = "fullAccess")] full_access: bool, categories: Categories, #[serde(rename = "safeActions")] safe_actions: SafeActions, #[serde(rename = "dangerousRequireConfirmation")] dangerous_require_confirmation: bool }
impl Default for AuditorConfig { fn default() -> Self { Self { mode: "notify".into(), power: true, full_access: false, categories: Categories::default(), safe_actions: SafeActions::default(), dangerous_require_confirmation: true } } }
fn normalized(mut c: AuditorConfig) -> AuditorConfig {
  if !["off","notify","audit","auto"].contains(&c.mode.as_str()) { c.mode = "notify".into(); }
  // Выключенная Валера не может оставаться в полном доступе.
  if !c.power { c.full_access = false; }
  c
}
fn config_path(root: &Path) -> PathBuf { root.join("valera-auditor.json") }
fn signals_path(root: &Path) -> PathBuf { root.join("valera-admin-signals.json") }
fn load_config(root: &Path) -> AuditorConfig {
  fs::read_to_string(config_path(root)).ok().and_then(|s| serde_json::from_str(&s).ok()).map(normalized).unwrap_or_default()
}
fn save_config(root: &Path, c: &AuditorConfig) -> Result<(), String> {
  fs::write(config_path(root), serde_json::to_string_pretty(c).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}
fn merge_patch(c: &mut AuditorConfig, patch: &Value) {
  let Some(o) = patch.as_object() else { return };
  if let Some(v) = o.get("mode").and_then(|v| v.as_str()) { c.mode = v.to_string(); }
  if let Some(v) = o.get("power").and_then(|v| v.as_bool()) { c.power = v; }
  if let Some(v) = o.get("fullAccess").and_then(|v| v.as_bool()) { c.full_access = v; }
  if let Some(v) = o.get("dangerousRequireConfirmation").and_then(|v| v.as_bool()) { c.dangerous_require_confirmation = v; }
  if let Some(obj) = o.get("categories").and_then(|v| v.as_object()) {
    if let Some(v) = obj.get("approvals").and_then(|v| v.as_bool()) { c.categories.approvals = v; }
    if let Some(v) = obj.get("questions").and_then(|v| v.as_bool()) { c.categories.questions = v; }
    if let Some(v) = obj.get("safety").and_then(|v| v.as_bool()) { c.categories.safety = v; }
    if let Some(v) = obj.get("audit").and_then(|v| v.as_bool()) { c.categories.audit = v; }
  }
  if let Some(obj) = o.get("safeActions").and_then(|v| v.as_object()) {
    if let Some(v) = obj.get("diagnostics").and_then(|v| v.as_bool()) { c.safe_actions.diagnostics = v; }
    if let Some(v) = obj.get("recommendedAnswers").and_then(|v| v.as_bool()) { c.safe_actions.recommended_answers = v; }
    if let Some(v) = obj.get("safeApprovals").and_then(|v| v.as_bool()) { c.safe_actions.safe_approvals = v; }
  }
}
fn category_of(item: &Value) -> &'static str {
  let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
  if kind == "approval" { return "approvals"; }
  if kind == "clarify" { return "audit"; }
  let text = [item.get("prompt"), item.get("title"), item.get("header"), item.get("questions")].into_iter().flatten().map(|v| v.to_string()).collect::<Vec<_>>().join(" ").to_lowercase();
  if text.contains("session-improvement") || text.contains("dsh-safety-session-backup") || text.contains("улучшить сессию") || text.contains("бэкап") || text.contains("dsh-safety") { return "safety"; }
  "questions"
}
fn enabled(c: &AuditorConfig, cat: &str) -> bool { match cat { "approvals" => c.categories.approvals, "safety" => c.categories.safety, "audit" => c.categories.audit, _ => c.categories.questions } }
fn can_auto(c: &AuditorConfig, item: &Value, cat: &str) -> bool {
  if c.mode != "auto" || !enabled(c, cat) { return false; }
  if item.get("autoConfirmable").and_then(|v| v.as_bool()) != Some(true) { return false; }
  if !item.get("recommendedPayload").map(|v| !v.is_null()).unwrap_or(false) { return false; }
  match cat { "approvals" => c.safe_actions.safe_approvals, "questions" | "safety" => c.safe_actions.recommended_answers, _ => false }
}
/// Пункт можно автоматически закрыть рекомендованным ответом.
fn item_auto_ready(item: &Value) -> bool {
  item.get("autoConfirmable").and_then(|v| v.as_bool()) == Some(true)
    && item.get("recommendedPayload").map(|v| !v.is_null()).unwrap_or(false)
}
fn item_id(item: &Value) -> Option<String> { item.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string()) }
fn read_stdin_json() -> Result<Value, String> {
  let mut s = String::new(); io::stdin().read_to_string(&mut s).map_err(|e| e.to_string())?;
  if s.trim().is_empty() { return Ok(json!({})); }
  serde_json::from_str(&s).map_err(|e| format!("invalid JSON: {e}"))
}
fn read_signals(root: &Path) -> Vec<Value> { fs::read_to_string(signals_path(root)).ok().and_then(|s| serde_json::from_str::<Vec<Value>>(&s).ok()).unwrap_or_default() }
fn main() {
  match run() { Ok(v) => println!("{}", v), Err(e) => { eprintln!("{e}"); std::process::exit(2); } }
}
fn run() -> Result<Value, String> {
  let args: Vec<String> = env::args().collect();
  let mut root: Option<String> = None; let mut cmd: Option<String> = None; let mut i = 1;
  while i < args.len() { if args[i] == "--root" && i + 1 < args.len() { root = Some(args[i+1].clone()); i += 2; } else if cmd.is_none() { cmd = Some(args[i].clone()); i += 1; } else { i += 1; } }
  let root = root.ok_or_else(|| "--root is required".to_string())?;
  let root = PathBuf::from(root); fs::create_dir_all(&root).map_err(|e| e.to_string())?;
  match cmd.as_deref().unwrap_or("") {
    "config" => Ok(json!({"ok": true, "auditor": load_config(&root)})),
    "update-config" => { let patch = read_stdin_json()?; let mut c = if patch.get("reset").and_then(|v| v.as_bool()) == Some(true) { AuditorConfig::default() } else { let mut c = load_config(&root); merge_patch(&mut c, &patch); c }; c = normalized(c); save_config(&root, &c)?; Ok(json!({"ok": true, "auditor": c})) },
    "handle-signal" => {
      let input = read_stdin_json()?; let c = load_config(&root);
      let text = input.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
      let items = input.get("items").and_then(|v| v.as_array()).cloned().unwrap_or_default();
      // Главный выключатель: выключенная Валера не принимает сигналы, не говорит и не действует.
      if !c.power { return Ok(json!({"ok": true, "power": false, "speak": "", "autoResolveId": null, "autoResolveIds": [], "fallbackIds": [], "signal": null, "auditor": c})); }
      let categories: Vec<String> = { let mut v = Vec::new(); for it in &items { let s = category_of(it).to_string(); if !v.contains(&s) { v.push(s); } } v };
      let is_enabled = categories.is_empty() || categories.iter().any(|cat| enabled(&c, cat));
      let mut auto_ids: Vec<String> = Vec::new();
      let mut fallback_ids: Vec<String> = Vec::new();
      if c.full_access {
        // Полный доступ: все пункты закрываются автоматически. Готовые рекомендации — сразу,
        // остальные — через резервный выбор лучшего варианта (fallbackIds).
        for it in &items {
          if let Some(id) = item_id(it) {
            if item_auto_ready(it) { auto_ids.push(id); } else { fallback_ids.push(id); }
          }
        }
      } else if c.mode == "auto" && items.len() == 1 {
        // Обычный авто-режим: только один безопасный пункт с рекомендацией.
        let it = &items[0];
        if can_auto(&c, it, category_of(it)) { if let Some(id) = item_id(it) { auto_ids.push(id); } }
      }
      let auto_id = auto_ids.first().cloned();
      let mut speak = if !is_enabled || c.mode == "off" { String::new() } else if let Some(id) = &auto_id {
        let it = items.iter().find(|it| item_id(it).as_deref() == Some(id.as_str()));
        let n = it.and_then(|it| it.get("sessionNumber")).and_then(|v| v.as_i64());
        let prompt = it.and_then(|it| it.get("prompt")).and_then(|v| v.as_str()).unwrap_or("");
        format!("Аудитор автоматически выбрал рекомендованное по сессии{}. {}", n.map(|x| format!(" {}", x)).unwrap_or_default(), prompt)
      } else { text.clone() };
      // В полном доступе Валера не перебивает пользователя объявлением каждой карточки.
      if c.full_access { speak = String::new(); }
      // In auto mode only the single safe item is decided automatically. Everything else stays with the user.
      if c.mode == "auto" && auto_id.is_none() && is_enabled && !c.full_access { speak = text.clone(); }
      let auto_resolved = !auto_ids.is_empty() || !fallback_ids.is_empty();
      let record = json!({"at": chrono_free_now(), "kind": "decision", "text": text, "categories": categories, "autoResolved": auto_resolved});
      let mut history = read_signals(&root); history.push(record.clone()); if history.len() > 80 { let cut = history.len() - 80; history.drain(0..cut); }
      let _ = fs::write(signals_path(&root), serde_json::to_string(&history).map_err(|e| e.to_string())?);
      Ok(json!({"ok": true, "power": true, "speak": speak, "autoResolveId": auto_id, "autoResolveIds": auto_ids, "fallbackIds": fallback_ids, "signal": record, "auditor": c}))
    },
    "signals" => Ok(json!({"ok": true, "signals": read_signals(&root), "auditor": load_config(&root)})),
    other => Err(format!("unknown command: {other}")),
  }
}
fn chrono_free_now() -> String {
  use std::time::{SystemTime, UNIX_EPOCH};
  let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
  format!("unix:{secs}")
}
