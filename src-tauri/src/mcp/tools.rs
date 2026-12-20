//! The MCP tools: what they are called, what they take, and what they do.
//!
//! Every tool only reads. Each one names a saved connection by id or name and
//! reuses Galeon's own listing and read paths (`listing`, `object_read`).

use super::store::{ConnectionStore, ConnectionSummary};
use crate::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};

/// Default and ceiling for `list_files`.
pub(super) const LIST_DEFAULT_LIMIT: usize = 200;
pub(super) const LIST_MAX_LIMIT: usize = 2_000;
/// Default and ceiling for `read_file`, in bytes. The ceiling keeps one reply
/// small enough for an AI app to take in.
pub(super) const READ_DEFAULT_BYTES: u64 = 256 * 1024;
pub(super) const READ_MAX_BYTES: u64 = 2 * 1024 * 1024;
/// Default and ceiling for `search_files` matches.
pub(super) const SEARCH_DEFAULT_RESULTS: usize = 50;
pub(super) const SEARCH_MAX_RESULTS: usize = 500;
/// How many entries one search may look at before it stops and says so.
pub(super) const SEARCH_SCAN_LIMIT: usize = 10_000;

/// How a tool call failed.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum ToolError {
    /// No tool by that name: a protocol error per the MCP spec.
    UnknownTool(String),
    /// The tool ran and failed. Reported to the model as a tool result with
    /// `isError`, so it can correct itself (a bad path, a wrong name).
    Failed(String),
}

impl From<String> for ToolError {
    fn from(message: String) -> Self {
        ToolError::Failed(message)
    }
}

fn connection_arg() -> Value {
    json!({
        "type": "string",
        "description": "The connection's id or name, from list_connections."
    })
}

fn path_arg(description: &str) -> Value {
    json!({ "type": "string", "description": description })
}

const PATH_HELP: &str = "For S3, Azure, GCS and WebDAV: a key relative to the bucket root, folders ending in '/', empty for the root. For SFTP and FTP: a server path, empty for the login folder.";

fn read_only(title: &str) -> Value {
    json!({
        "title": title,
        "readOnlyHint": true,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": true
    })
}

/// The `tools/list` result.
pub(super) fn tool_definitions() -> Value {
    json!([
        {
            "name": "list_connections",
            "title": "List saved connections",
            "description": "List the storage connections saved in Galeon (S3, SFTP, FTP/FTPS, WebDAV, Azure Blob, Google Cloud Storage). Returns each connection's id, name, protocol and location. Never returns keys or passwords.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
            "annotations": read_only("List saved connections")
        },
        {
            "name": "list_files",
            "title": "List a folder",
            "description": format!("List the files and folders directly inside a folder of a saved connection. {PATH_HELP}"),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "connection": connection_arg(),
                    "path": path_arg("The folder to list."),
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": LIST_MAX_LIMIT,
                        "description": format!("Most entries to return (default {LIST_DEFAULT_LIMIT}).")
                    }
                },
                "required": ["connection"],
                "additionalProperties": false
            },
            "annotations": read_only("List a folder")
        },
        {
            "name": "read_file",
            "title": "Read a file",
            "description": format!("Read a file from a saved connection. Text comes back as text, PNG/JPEG/GIF/WebP images as images; other binary files are described, not returned. Long files are cut at max_bytes. {PATH_HELP}"),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "connection": connection_arg(),
                    "path": path_arg("The file to read."),
                    "max_bytes": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": READ_MAX_BYTES,
                        "description": format!("Most bytes to read from the start of the file (default {READ_DEFAULT_BYTES}).")
                    }
                },
                "required": ["connection", "path"],
                "additionalProperties": false
            },
            "annotations": read_only("Read a file")
        },
        {
            "name": "search_files",
            "title": "Find files by name",
            "description": format!("Find files and folders whose name matches, searching a folder and everything under it. The query is a case-insensitive part of the name, or a glob such as '*.csv' or 'report-202?-*'. Large trees are searched up to {SEARCH_SCAN_LIMIT} entries; the result says if the search stopped early. {PATH_HELP}"),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "connection": connection_arg(),
                    "query": { "type": "string", "description": "Part of a name, or a glob pattern." },
                    "path": path_arg("The folder to search under (default: the root)."),
                    "max_results": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": SEARCH_MAX_RESULTS,
                        "description": format!("Most matches to return (default {SEARCH_DEFAULT_RESULTS}).")
                    }
                },
                "required": ["connection", "query"],
                "additionalProperties": false
            },
            "annotations": read_only("Find files by name")
        }
    ])
}

/// Run a tool and return its MCP `content` items.
pub(super) async fn call_tool(
    store: &ConnectionStore,
    name: &str,
    args: &Value,
) -> Result<Vec<Value>, ToolError> {
    match name {
        "list_connections" => list_connections(store),
        "list_files" => with_session(store, args, |session| list_files(session, args)).await,
        "read_file" => with_session(store, args, |session| read_file(session, args)).await,
        "search_files" => with_session(store, args, |session| search_files(session, args)).await,
        other => Err(ToolError::UnknownTool(other.to_string())),
    }
}

/// Resolve the `connection` argument, run `run` on its session, and drop the
/// session if the call fails so the next call reconnects.
async fn with_session<F, Fut>(
    store: &ConnectionStore,
    args: &Value,
    run: F,
) -> Result<Vec<Value>, ToolError>
where
    F: FnOnce(StorageSession) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<Value>, String>>,
{
    let profile = store.find(&string_arg(args, "connection").unwrap_or_default())?;
    let session = store.session(&profile).await?;
    match run(session).await {
        Ok(content) => Ok(content),
        Err(err) => {
            store.forget(&profile.id).await;
            Err(ToolError::Failed(err))
        }
    }
}

fn list_connections(store: &ConnectionStore) -> Result<Vec<Value>, ToolError> {
    let connections: Vec<ConnectionSummary> = store
        .profiles()?
        .iter()
        .map(ConnectionSummary::of)
        .collect();
    if connections.is_empty() {
        return Ok(vec![text(
            "Galeon has no saved connections yet. Save one in the Galeon app first.",
        )]);
    }
    Ok(vec![json_text(&json!({ "connections": connections }))])
}

async fn list_files(session: StorageSession, args: &Value) -> Result<Vec<Value>, String> {
    let path = path_from(args, "path")?;
    let limit = bounded_arg(
        args,
        "limit",
        LIST_DEFAULT_LIMIT as u64,
        LIST_MAX_LIMIT as u64,
    )? as usize;
    let objects = list_remote_dir(&session, &path, Some(limit)).await?;
    let truncated = objects.len() >= limit;
    let entries: Vec<Value> = objects.iter().map(entry_json).collect();
    Ok(vec![json_text(&json!({
        "path": path,
        "entries": entries,
        "truncated": truncated,
    }))])
}

async fn read_file(session: StorageSession, args: &Value) -> Result<Vec<Value>, String> {
    let path = path_from(args, "path")?;
    if path.is_empty() || path.ends_with('/') {
        return Err("Name a file to read; use list_files for a folder.".to_string());
    }
    let max_bytes = bounded_arg(args, "max_bytes", READ_DEFAULT_BYTES, READ_MAX_BYTES)?;
    let size = object_read::object_size(&session, &path).await?;
    let bytes = object_read::read_object_head(&session, &path, max_bytes).await?;
    Ok(file_content(&path, size, &bytes))
}

/// Turn the bytes read from `path` into MCP content: text, an image, or a
/// description of a binary file.
pub(super) fn file_content(path: &str, size: u64, bytes: &[u8]) -> Vec<Value> {
    let truncated = (bytes.len() as u64) < size;
    if let Some(mime) = image_mime(path) {
        if truncated {
            return vec![text(&format!(
                "{path} is an image of {size} bytes, larger than max_bytes allows. Ask again with max_bytes of at least {size} (up to {READ_MAX_BYTES})."
            ))];
        }
        return vec![json!({ "type": "image", "data": STANDARD.encode(bytes), "mimeType": mime })];
    }
    match decode_text(bytes) {
        Some(body) => {
            let mut content = vec![text(body)];
            if truncated {
                content.push(text(&format!(
                    "[Showed the first {} of {size} bytes. Ask again with a larger max_bytes, up to {READ_MAX_BYTES}, to read more.]",
                    bytes.len()
                )));
            }
            content
        }
        None => vec![text(&format!(
            "{path} is a binary file of {size} bytes, so its contents are not shown."
        ))],
    }
}

/// The UTF-8 text in `bytes`, or `None` for binary data. A multi-byte
/// character cut off by the read limit is dropped rather than counted as
/// binary.
pub(super) fn decode_text(bytes: &[u8]) -> Option<&str> {
    let sample = &bytes[..bytes.len().min(8 * 1024)];
    if sample.contains(&0) {
        return None;
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => Some(text),
        // `error_len() == None` means the input ended mid-character.
        Err(err) if err.error_len().is_none() => {
            std::str::from_utf8(&bytes[..err.valid_up_to()]).ok()
        }
        Err(_) => None,
    }
}

fn image_mime(path: &str) -> Option<&'static str> {
    let ext = path.rsplit('.').next()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

async fn search_files(session: StorageSession, args: &Value) -> Result<Vec<Value>, String> {
    let root = path_from(args, "path")?;
    let query = string_arg(args, "query").unwrap_or_default();
    let matcher = NameMatcher::new(&query)?;
    let max_results = bounded_arg(
        args,
        "max_results",
        SEARCH_DEFAULT_RESULTS as u64,
        SEARCH_MAX_RESULTS as u64,
    )? as usize;

    // Breadth-first over folders with the same one-level listing the app
    // uses, so it works the same on every protocol.
    let mut folders = std::collections::VecDeque::from([root.clone()]);
    let mut found = Vec::new();
    let mut scanned = 0usize;
    let mut complete = true;
    while let Some(folder) = folders.pop_front() {
        let budget = SEARCH_SCAN_LIMIT - scanned;
        let objects = list_remote_dir(&session, &folder, Some(budget)).await?;
        if objects.len() >= budget {
            complete = false;
        }
        scanned += objects.len();
        for object in &objects {
            if matcher.matches(&object.name) {
                found.push(entry_json(object));
                if found.len() >= max_results {
                    break;
                }
            }
            if matches!(object.object_type, ObjectType::Folder) {
                folders.push_back(object.full_key.clone());
            }
        }
        // Stopping at max_results leaves the rest of the tree unsearched.
        if found.len() >= max_results {
            complete = false;
            break;
        }
        if scanned >= SEARCH_SCAN_LIMIT {
            complete = false;
            break;
        }
    }
    Ok(vec![json_text(&json!({
        "path": root,
        "query": query,
        "matches": found,
        "complete": complete,
        "scanned": scanned,
    }))])
}

/// Name matching for `search_files`: a glob when the query has glob
/// characters, otherwise a substring. Both ignore case.
pub(super) enum NameMatcher {
    Glob(glob::Pattern),
    Substring(String),
}

impl NameMatcher {
    pub(super) fn new(query: &str) -> Result<Self, String> {
        let query = query.trim();
        if query.is_empty() {
            return Err("Give a query: part of a name, or a glob such as '*.csv'.".to_string());
        }
        if query.contains(['*', '?', '[']) {
            glob::Pattern::new(query)
                .map(NameMatcher::Glob)
                .map_err(|e| format!("\"{query}\" is not a valid pattern: {e}"))
        } else {
            Ok(NameMatcher::Substring(query.to_lowercase()))
        }
    }

    pub(super) fn matches(&self, name: &str) -> bool {
        match self {
            NameMatcher::Glob(pattern) => pattern.matches_with(
                name,
                glob::MatchOptions {
                    case_sensitive: false,
                    require_literal_separator: false,
                    require_literal_leading_dot: false,
                },
            ),
            NameMatcher::Substring(part) => name.to_lowercase().contains(part.as_str()),
        }
    }
}

fn entry_json(object: &GaleonObject) -> Value {
    let is_folder = matches!(object.object_type, ObjectType::Folder);
    let mut entry = json!({
        "name": object.name,
        "path": object.full_key,
        "type": if is_folder { "folder" } else { "file" },
    });
    if !is_folder {
        if let Some(size) = object.size_bytes {
            entry["size"] = json!(size);
        }
        if let Some(modified) = &object.last_modified {
            entry["modified"] = json!(modified);
        }
    }
    entry
}

fn string_arg(args: &Value, name: &str) -> Option<String> {
    args.get(name).and_then(Value::as_str).map(str::to_string)
}

/// A path argument, empty when absent. Refuses `..` segments, as the app's
/// own preview does, so a path always means what it says.
pub(super) fn path_from(args: &Value, name: &str) -> Result<String, String> {
    let path = string_arg(args, name).unwrap_or_default();
    if path.split(['/', '\\']).any(|segment| segment == "..") {
        return Err("Paths may not contain '..'.".to_string());
    }
    Ok(path.trim().to_string())
}

/// An optional positive integer argument, clamped to `max`.
pub(super) fn bounded_arg(args: &Value, name: &str, default: u64, max: u64) -> Result<u64, String> {
    match args.get(name) {
        None | Some(Value::Null) => Ok(default),
        Some(value) => match value.as_u64() {
            Some(0) | None => Err(format!("{name} must be a whole number of 1 or more.")),
            Some(n) => Ok(n.min(max)),
        },
    }
}

fn text(body: &str) -> Value {
    json!({ "type": "text", "text": body })
}

fn json_text(value: &Value) -> Value {
    text(&serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string()))
}
