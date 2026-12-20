//! Protocol, tool and profile tests for the MCP server. None of these touch
//! the network; the MinIO round trip lives in `integrity_e2e::mcp`.

use super::store::{config_dir_from, find_profile, with_saved_secrets, ConnectionSummary};
use super::tools::{bounded_arg, decode_text, file_content, path_from, NameMatcher};
use super::*;
use crate::{now_ms, ConnectionProfile};
use serde_json::{json, Value};
use std::path::PathBuf;

fn temp_config_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("galeon-mcp-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn server_with(tag: &str, profiles: Value) -> (McpServer, PathBuf) {
    let dir = temp_config_dir(tag);
    std::fs::write(
        dir.join("config.json"),
        json!({ "profiles": profiles, "presignHistory": [] }).to_string(),
    )
    .unwrap();
    (McpServer::new(ConnectionStore::new(dir.clone())), dir)
}

fn profile(value: Value) -> ConnectionProfile {
    serde_json::from_value(value).unwrap()
}

async fn ask(server: &McpServer, message: Value) -> Value {
    let reply = server
        .handle_line(&message.to_string())
        .await
        .expect("a request gets a reply");
    serde_json::from_str(&reply).unwrap()
}

async fn call_tool(server: &McpServer, name: &str, arguments: Value) -> Value {
    ask(
        server,
        json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call",
                "params": { "name": name, "arguments": arguments } }),
    )
    .await
}

fn first_text(reply: &Value) -> String {
    reply["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

#[test]
fn only_a_first_argument_of_mcp_starts_the_server() {
    let args = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert!(is_mcp_invocation(args(&["galeon", "mcp"]).into_iter()));
    assert!(!is_mcp_invocation(args(&["galeon"]).into_iter()));
    assert!(!is_mcp_invocation(
        args(&["galeon", "/tmp/notes.txt", "mcp"]).into_iter()
    ));
}

#[tokio::test]
async fn initialize_agrees_on_a_protocol_version() {
    let (server, _) = server_with("init", json!([]));
    let reply = ask(
        &server,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize",
                "params": { "protocolVersion": "2025-03-26", "capabilities": {},
                            "clientInfo": { "name": "test", "version": "0" } } }),
    )
    .await;
    assert_eq!(reply["id"], 1);
    assert_eq!(reply["result"]["protocolVersion"], "2025-03-26");
    assert_eq!(reply["result"]["serverInfo"]["name"], "galeon");
    assert!(reply["result"]["capabilities"]["tools"].is_object());

    let reply = ask(
        &server,
        json!({ "jsonrpc": "2.0", "id": 2, "method": "initialize",
                "params": { "protocolVersion": "1999-01-01" } }),
    )
    .await;
    assert_eq!(reply["result"]["protocolVersion"], "2025-06-18");
}

#[tokio::test]
async fn notifications_and_client_responses_get_no_reply() {
    let (server, _) = server_with("notify", json!([]));
    let notification = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
    assert!(server
        .handle_line(&notification.to_string())
        .await
        .is_none());
    let response = json!({ "jsonrpc": "2.0", "id": 3, "result": {} });
    assert!(server.handle_line(&response.to_string()).await.is_none());
}

#[tokio::test]
async fn bad_messages_get_json_rpc_errors() {
    let (server, _) = server_with("errors", json!([]));

    let reply: Value =
        serde_json::from_str(&server.handle_line("{not json").await.unwrap()).unwrap();
    assert_eq!(reply["error"]["code"], -32700);
    assert_eq!(reply["id"], Value::Null);

    let reply = ask(
        &server,
        json!({ "jsonrpc": "2.0", "id": 4, "method": "resources/list" }),
    )
    .await;
    assert_eq!(reply["error"]["code"], -32601);
    assert_eq!(reply["id"], 4);

    let reply = call_tool(&server, "delete_bucket", json!({})).await;
    assert_eq!(reply["error"]["code"], -32602);

    let reply = ask(
        &server,
        json!({ "jsonrpc": "2.0", "id": 5, "method": "ping" }),
    )
    .await;
    assert_eq!(reply["result"], json!({}));
}

#[tokio::test]
async fn every_tool_is_read_only() {
    let (server, _) = server_with("tools", json!([]));
    let reply = ask(
        &server,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
    )
    .await;
    let tools = reply["result"]["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(
        names,
        vec![
            "list_connections",
            "list_files",
            "read_file",
            "search_files"
        ]
    );
    for tool in tools {
        assert_eq!(
            tool["annotations"]["readOnlyHint"], true,
            "{}",
            tool["name"]
        );
        assert_eq!(tool["annotations"]["destructiveHint"], false);
        assert_eq!(tool["inputSchema"]["type"], "object");
    }
}

#[tokio::test]
async fn list_connections_never_returns_secrets() {
    let (server, _) = server_with(
        "list",
        json!([
            { "id": "s3-1", "name": "Photos", "protocol": "s3", "bucket": "photos",
              "endpoint": "https://s3.example.test", "accessKey": "AKIAEXAMPLEKEY",
              "secretKey": "very-secret-value" },
            { "id": "sftp-1", "name": "NAS", "protocol": "sftp", "host": "nas.example.test",
              "port": 2222, "username": "deploy-user", "keyPath": "/home/me/.ssh/id_private" }
        ]),
    );
    let reply = call_tool(&server, "list_connections", json!({})).await;
    assert_eq!(reply["result"]["isError"], false);
    let text = first_text(&reply);
    for secret in [
        "AKIAEXAMPLEKEY",
        "very-secret-value",
        "deploy-user",
        "id_private",
    ] {
        assert!(!text.contains(secret), "leaked {secret}: {text}");
    }
    let listed: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(
        listed["connections"],
        json!([
            { "id": "s3-1", "name": "Photos", "protocol": "s3",
              "location": "photos at https://s3.example.test" },
            { "id": "sftp-1", "name": "NAS", "protocol": "sftp",
              "location": "nas.example.test:2222" }
        ])
    );
}

#[tokio::test]
async fn an_empty_config_says_so() {
    let dir = temp_config_dir("empty");
    let server = McpServer::new(ConnectionStore::new(dir));
    let reply = call_tool(&server, "list_connections", json!({})).await;
    assert!(first_text(&reply).contains("no saved connections"));
}

#[tokio::test]
async fn tool_failures_come_back_as_tool_errors() {
    let (server, _) = server_with(
        "fail",
        json!([{ "id": "mcp-no-keys-zz9", "name": "A", "protocol": "s3" }]),
    );

    let reply = call_tool(&server, "list_files", json!({ "connection": "Nope" })).await;
    assert_eq!(reply["result"]["isError"], true);
    assert!(first_text(&reply).contains("list_connections"));

    // An S3 profile with nothing in the keyring fails before any network call.
    let reply = call_tool(&server, "list_files", json!({ "connection": "A" })).await;
    assert_eq!(reply["result"]["isError"], true);
    assert!(
        first_text(&reply).contains("no saved access keys"),
        "{}",
        first_text(&reply)
    );
}

#[test]
fn profiles_are_found_by_id_then_by_name() {
    let profiles = vec![
        profile(json!({ "id": "1", "name": "Photos" })),
        profile(json!({ "id": "2", "name": "Backups" })),
        profile(json!({ "id": "3", "name": "backups" })),
    ];
    assert_eq!(find_profile(profiles.clone(), "1").unwrap().name, "Photos");
    assert_eq!(find_profile(profiles.clone(), " photos ").unwrap().id, "1");
    let ambiguous = find_profile(profiles.clone(), "BACKUPS").unwrap_err();
    assert!(ambiguous.contains("2, 3"), "{ambiguous}");
    assert!(find_profile(profiles.clone(), "Music").is_err());
    assert!(find_profile(profiles, "").is_err());
}

#[test]
fn summaries_name_where_each_protocol_points() {
    let summary = |value: Value| ConnectionSummary::of(&profile(value)).location;
    assert_eq!(
        summary(json!({ "id": "1", "name": "x", "bucket": "b" })),
        "b"
    );
    assert_eq!(
        summary(json!({ "id": "1", "name": "x", "protocol": "ftp", "host": "h" })),
        "h"
    );
    assert_eq!(
        summary(json!({ "id": "1", "name": "x", "protocol": "webdav", "endpoint": "https://d" })),
        "https://d"
    );
}

#[test]
fn the_config_dir_matches_the_app() {
    let base = PathBuf::from("/config");
    assert_eq!(
        config_dir_from(None, Some(base.clone())).unwrap(),
        base.join("com.fizto.galeon")
    );
    assert_eq!(
        config_dir_from(Some("/elsewhere".into()), Some(base.clone())).unwrap(),
        PathBuf::from("/elsewhere")
    );
    assert_eq!(
        config_dir_from(Some("".into()), Some(base.clone())).unwrap(),
        base.join("com.fizto.galeon")
    );
    assert!(config_dir_from(None, None).is_err());

    // Tauri's app_config_dir joins the bundle identifier; the server joins the
    // keyring service name. They must stay the same string.
    let tauri_conf: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    assert_eq!(
        tauri_conf["identifier"],
        crate::credentials::KEYRING_SERVICE
    );
}

#[test]
fn saved_secrets_fill_the_profile_like_the_app_does() {
    let dir = temp_config_dir("secrets");
    let cache = crate::credentials::CredentialCache::new();
    let now = now_ms();
    let id = |tag: &str| format!("mcp-test-{tag}-{}", uuid::Uuid::new_v4());

    let s3_id = id("s3");
    cache.insert(&s3_id, Some("AK".into()), Some("SK".into()), None, now);
    let (s3, password, tunnel) = with_saved_secrets(
        profile(json!({ "id": s3_id, "name": "S3", "protocol": "s3",
                        "dangerDisableSslVerification": true })),
        &cache,
        &dir,
    )
    .unwrap();
    assert_eq!(s3.access_key.as_deref(), Some("AK"));
    assert_eq!(s3.secret_key.as_deref(), Some("SK"));
    assert_eq!(s3.danger_disable_ssl_verification, Some(true));
    assert_eq!(password, None);
    assert_eq!(tunnel, None);

    let sftp_id = id("sftp");
    cache.insert(&sftp_id, None, Some("pw".into()), None, now);
    let (sftp, password, _) = with_saved_secrets(
        profile(json!({ "id": sftp_id, "name": "SFTP", "protocol": "sftp",
                        "dangerDisableSslVerification": true })),
        &cache,
        &dir,
    )
    .unwrap();
    assert_eq!(password.as_deref(), Some("pw"));
    assert_eq!(sftp.access_key, None);
    assert_eq!(sftp.danger_disable_ssl_verification, None);

    let gcs_id = id("gcs");
    cache.insert(&gcs_id, None, Some("{\"pasted\":true}".into()), None, now);
    let (_, password, _) = with_saved_secrets(
        profile(json!({ "id": gcs_id, "name": "GCS", "protocol": "gcs",
                        "credentialPath": "/keys/sa.json" })),
        &cache,
        &dir,
    )
    .unwrap();
    assert_eq!(password, None, "a JSON file path wins over a pasted key");
}

#[test]
fn text_is_decoded_and_binary_is_not() {
    assert_eq!(decode_text(b"hello"), Some("hello"));
    // "é" is two bytes; a read limit can cut it in half.
    let cut = &"café".as_bytes()[..4];
    assert_eq!(decode_text(cut), Some("caf"));
    assert_eq!(decode_text(b"a\0b"), None);
    assert_eq!(decode_text(&[0xff, 0xfe, 0x41, 0x42]), None);
}

#[test]
fn file_content_marks_cut_text_and_whole_images() {
    let content = file_content("notes.txt", 10, b"hello");
    assert_eq!(content[0]["text"], "hello");
    assert!(content[1]["text"]
        .as_str()
        .unwrap()
        .contains("first 5 of 10 bytes"));

    let content = file_content("notes.txt", 5, b"hello");
    assert_eq!(content.len(), 1);

    let png = [0x89, b'P', b'N', b'G'];
    let content = file_content("Logo.PNG", 4, &png);
    assert_eq!(content[0]["type"], "image");
    assert_eq!(content[0]["mimeType"], "image/png");

    let content = file_content("big.jpg", 100, &png);
    assert_eq!(content[0]["type"], "text");

    let content = file_content("archive.zip", 3, &[0, 1, 2]);
    assert!(content[0]["text"]
        .as_str()
        .unwrap()
        .contains("binary file of 3 bytes"));
}

#[test]
fn names_match_by_glob_or_substring_ignoring_case() {
    let glob = NameMatcher::new("*.CSV").unwrap();
    assert!(glob.matches("sales.csv"));
    assert!(!glob.matches("sales.csv.bak"));
    let part = NameMatcher::new("Report").unwrap();
    assert!(part.matches("q3-report-final.pdf"));
    assert!(!part.matches("summary.pdf"));
    assert!(NameMatcher::new("  ").is_err());
    assert!(NameMatcher::new("[").is_err());
}

#[test]
fn arguments_are_checked() {
    assert!(path_from(&json!({ "path": "a/../b" }), "path").is_err());
    assert!(path_from(&json!({ "path": "..\\b" }), "path").is_err());
    assert_eq!(
        path_from(&json!({ "path": "a..b/c" }), "path").unwrap(),
        "a..b/c"
    );
    assert_eq!(path_from(&json!({}), "path").unwrap(), "");

    assert_eq!(bounded_arg(&json!({}), "limit", 5, 10).unwrap(), 5);
    assert_eq!(
        bounded_arg(&json!({ "limit": 50 }), "limit", 5, 10).unwrap(),
        10
    );
    assert!(bounded_arg(&json!({ "limit": 0 }), "limit", 5, 10).is_err());
    assert!(bounded_arg(&json!({ "limit": "many" }), "limit", 5, 10).is_err());
}

#[tokio::test]
async fn serve_answers_each_line_on_its_own_line() {
    let (server, _) = server_with("serve", json!([]));
    let input = concat!(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        "\n\n",
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        "\n"
    );
    let mut output: Vec<u8> = Vec::new();
    serve(&server, input.as_bytes(), &mut output).await.unwrap();
    let lines: Vec<Value> = String::from_utf8(output)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["id"], 1);
    assert_eq!(lines[1]["id"], 2);
}
