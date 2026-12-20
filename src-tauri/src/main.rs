// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `galeon mcp` serves the read-only MCP server on stdin/stdout for an AI
    // app instead of opening the window (see docs/MCP.md).
    if galeon_lib::mcp::is_mcp_invocation(std::env::args()) {
        std::process::exit(galeon_lib::mcp::run_stdio());
    }
    galeon_lib::run();
}
