//! Read-only MCP server: `galeon mcp`.
//!
//! An AI app (Claude Desktop, Claude Code, Cursor, ...) starts the Galeon
//! binary with the `mcp` argument and speaks the Model Context Protocol to it
//! over stdin/stdout. The server reads the connections saved in Galeon's config
//! directory, loads their secrets from the OS keyring itself, and opens
//! sessions through `session_open`, the same path the app uses. The AI app
//! only ever sees connection names, file listings and file contents: never a
//! key or password.
//!
//! The tools are read-only (list, search, read). Anything that writes to
//! storage is deliberately absent until it can ask for a confirmation in
//! Galeon first.
//!
//! The server runs only while the AI app keeps it open; it does not need the
//! Galeon window and starts no background service. Setup notes: `docs/MCP.md`.

mod rpc;
mod store;
mod tools;

#[cfg(test)]
mod tests;

pub use rpc::McpServer;
pub use store::{config_dir, ConnectionStore};

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// The argument that switches the Galeon binary into MCP server mode.
pub const MCP_ARG: &str = "mcp";

/// True when the process was started as `galeon mcp`.
///
/// Only the first argument counts, so a file the OS asks the app to open can
/// never switch it into server mode by accident.
pub fn is_mcp_invocation(mut args: impl Iterator<Item = String>) -> bool {
    args.nth(1).as_deref() == Some(MCP_ARG)
}

/// Serve MCP on stdin/stdout until the client closes stdin. Returns the
/// process exit code.
///
/// stdout carries protocol messages only; diagnostics go to stderr, which MCP
/// clients show in their logs.
pub fn run_stdio() -> i32 {
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(err) => {
            eprintln!("galeon mcp: failed to start the async runtime: {err}");
            return 1;
        }
    };

    let code = runtime.block_on(async {
        let dir = match config_dir() {
            Ok(dir) => dir,
            Err(err) => {
                eprintln!("galeon mcp: {err}");
                return 1;
            }
        };
        let server = McpServer::new(ConnectionStore::new(dir));
        let code = match serve(&server, tokio::io::stdin(), tokio::io::stdout()).await {
            Ok(()) => 0,
            Err(err) => {
                eprintln!("galeon mcp: {err}");
                1
            }
        };
        // Dropping the server closes its sessions and any SSH tunnels before
        // the process exits (process::exit would skip their destructors).
        drop(server);
        code
    });
    runtime.shutdown_timeout(std::time::Duration::from_secs(2));
    code
}

/// Read newline-delimited JSON-RPC messages from `input` and write each reply
/// to `output` on its own line.
pub async fn serve<R, W>(server: &McpServer, input: R, mut output: W) -> std::io::Result<()>
where
    R: tokio::io::AsyncRead + Unpin,
    W: tokio::io::AsyncWrite + Unpin,
{
    let mut lines = BufReader::new(input).lines();
    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        if let Some(reply) = server.handle_line(&line).await {
            output.write_all(reply.as_bytes()).await?;
            output.write_all(b"\n").await?;
            output.flush().await?;
        }
    }
    Ok(())
}
