//! The MCP server against MinIO: a saved S3 profile is listed, searched and
//! read through `galeon mcp`'s JSON-RPC surface, end to end.
//!
//! Secrets are seeded into the server's credential cache, not the mock
//! keyring, so parallel credential tests cannot clobber them.

use super::*;
use crate::mcp::{ConnectionStore, McpServer};
use crate::now_ms;
use serde_json::{json, Value};

async fn call(server: &McpServer, name: &str, arguments: Value) -> Value {
    let request = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                          "params": { "name": name, "arguments": arguments } });
    let reply: Value =
        serde_json::from_str(&server.handle_line(&request.to_string()).await.unwrap()).unwrap();
    assert_eq!(reply["result"]["isError"], false, "{name} failed: {reply}");
    reply["result"].clone()
}

fn json_body(result: &Value) -> Value {
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[tokio::test]
async fn test_mcp_lists_searches_and_reads_minio() {
    let _guard = TEST_SERIAL_MUTEX.lock().await;
    let ctx = TestContext::setup("mcp_e2e").await;
    let op = ctx.operator();
    op.write("mcp_e2e/notes/hello.txt", "hello from galeon")
        .await
        .unwrap();
    op.write("mcp_e2e/notes/deep/report-2026.csv", "a,b\n1,2\n")
        .await
        .unwrap();
    op.write("mcp_e2e/blob.bin", vec![0u8, 159, 146, 150])
        .await
        .unwrap();

    let config_dir = ctx.temp_dir.join("galeon-config");
    std::fs::create_dir_all(&config_dir).unwrap();
    let profile_id = format!("mcp-e2e-{}", uuid::Uuid::new_v4());
    std::fs::write(
        config_dir.join("config.json"),
        json!({
            "profiles": [{
                "id": profile_id, "name": "Local MinIO", "protocol": "s3",
                "endpoint": "http://localhost:9000", "region": "us-east-1",
                "bucket": "galeon-test", "useVirtualHostStyle": false
            }],
            "presignHistory": []
        })
        .to_string(),
    )
    .unwrap();
    let server = McpServer::new(ConnectionStore::new(config_dir));
    server.store().credential_cache().insert(
        &profile_id,
        Some("galeon".to_string()),
        Some("galeon-dev-secret".to_string()),
        None,
        now_ms(),
    );

    let listing = json_body(
        &call(
            &server,
            "list_files",
            json!({ "connection": "local minio", "path": "mcp_e2e/notes/" }),
        )
        .await,
    );
    let names: Vec<&str> = listing["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"hello.txt"), "{listing}");
    assert!(names.contains(&"deep"), "{listing}");
    assert_eq!(listing["truncated"], false);

    let read = call(
        &server,
        "read_file",
        json!({ "connection": profile_id, "path": "mcp_e2e/notes/hello.txt" }),
    )
    .await;
    assert_eq!(read["content"][0]["text"], "hello from galeon");

    let head = call(
        &server,
        "read_file",
        json!({ "connection": profile_id, "path": "mcp_e2e/notes/hello.txt", "max_bytes": 5 }),
    )
    .await;
    assert_eq!(head["content"][0]["text"], "hello");
    assert!(head["content"][1]["text"]
        .as_str()
        .unwrap()
        .contains("first 5 of 17 bytes"));

    let binary = call(
        &server,
        "read_file",
        json!({ "connection": profile_id, "path": "mcp_e2e/blob.bin" }),
    )
    .await;
    assert!(binary["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("binary file of 4 bytes"));

    let found = json_body(
        &call(
            &server,
            "search_files",
            json!({ "connection": profile_id, "path": "mcp_e2e/", "query": "*.csv" }),
        )
        .await,
    );
    let paths: Vec<&str> = found["matches"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, vec!["mcp_e2e/notes/deep/report-2026.csv"]);
    assert_eq!(found["complete"], true);

    ctx.cleanup().await;
}
