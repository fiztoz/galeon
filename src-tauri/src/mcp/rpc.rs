//! JSON-RPC 2.0 framing for MCP: one message per line in, one reply per line
//! out. Only what a tools-only server needs: `initialize`, `ping`,
//! `tools/list` and `tools/call`.

use super::store::ConnectionStore;
use super::tools::{self, ToolError};
use serde_json::{json, Value};

/// Protocol versions this server speaks, newest first. A client asking for
/// one of them gets it back; anything else gets the newest.
pub(super) const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

const PARSE_ERROR: i64 = -32700;
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;

const INSTRUCTIONS: &str = "Read-only access to the storage connections saved in Galeon. \
Call list_connections first, then pass a connection's id or name to list_files, search_files \
or read_file. Keys and passwords stay inside Galeon and are never returned.";

struct RpcError {
    code: i64,
    message: String,
}

impl RpcError {
    fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

/// The MCP server: protocol handling over a [`ConnectionStore`].
pub struct McpServer {
    store: ConnectionStore,
}

impl McpServer {
    pub fn new(store: ConnectionStore) -> Self {
        Self { store }
    }

    #[cfg(test)]
    pub(crate) fn store(&self) -> &ConnectionStore {
        &self.store
    }

    /// Handle one line from the client. Returns the reply line, or `None` for
    /// notifications and for responses to requests this server never sends.
    pub async fn handle_line(&self, line: &str) -> Option<String> {
        let message: Value = match serde_json::from_str(line) {
            Ok(message) => message,
            Err(err) => {
                return Some(error_reply(
                    Value::Null,
                    RpcError::new(PARSE_ERROR, format!("Parse error: {err}")),
                ))
            }
        };
        let Some(object) = message.as_object() else {
            return Some(error_reply(
                Value::Null,
                RpcError::new(INVALID_REQUEST, "Expected a JSON-RPC object."),
            ));
        };
        let id = object.get("id").cloned();
        let Some(method) = object.get("method").and_then(Value::as_str) else {
            // A response to a server request; this server sends none.
            if object.contains_key("result") || object.contains_key("error") {
                return None;
            }
            return Some(error_reply(
                id.unwrap_or(Value::Null),
                RpcError::new(INVALID_REQUEST, "Missing method."),
            ));
        };
        // Notifications (no id) never get a reply, even when unknown.
        let id = id?;
        let params = object.get("params").cloned().unwrap_or(Value::Null);
        Some(match self.handle_request(method, &params).await {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string(),
            Err(err) => error_reply(id, err),
        })
    }

    async fn handle_request(&self, method: &str, params: &Value) -> Result<Value, RpcError> {
        match method {
            "initialize" => Ok(initialize_result(params)),
            "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({ "tools": tools::tool_definitions() })),
            "tools/call" => self.call_tool(params).await,
            other => Err(RpcError::new(
                METHOD_NOT_FOUND,
                format!("Method not found: {other}"),
            )),
        }
    }

    async fn call_tool(&self, params: &Value) -> Result<Value, RpcError> {
        let name = params
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(|| RpcError::new(INVALID_PARAMS, "tools/call needs a tool name."))?;
        let args = params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));
        match tools::call_tool(&self.store, name, &args).await {
            Ok(content) => Ok(json!({ "content": content, "isError": false })),
            Err(ToolError::Failed(message)) => Ok(json!({
                "content": [{ "type": "text", "text": message }],
                "isError": true
            })),
            Err(ToolError::UnknownTool(name)) => Err(RpcError::new(
                INVALID_PARAMS,
                format!("Unknown tool: {name}"),
            )),
        }
    }
}

fn initialize_result(params: &Value) -> Value {
    let requested = params.get("protocolVersion").and_then(Value::as_str);
    let version = requested
        .filter(|v| SUPPORTED_PROTOCOL_VERSIONS.contains(v))
        .unwrap_or(SUPPORTED_PROTOCOL_VERSIONS[0]);
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": {
            "name": "galeon",
            "title": "Galeon",
            "version": env!("CARGO_PKG_VERSION")
        },
        "instructions": INSTRUCTIONS
    })
}

fn error_reply(id: Value, err: RpcError) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": err.code, "message": err.message }
    })
    .to_string()
}
