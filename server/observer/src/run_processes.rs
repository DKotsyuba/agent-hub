//! Same-connection Run capability and execution fences for owner process observation.

use crate::{
    contract::{ReadError, ReadRequest, Resource},
    run::{connect, rpc},
};
use serde_json::{Value, json};
use std::path::Path;

/// Validates an opaque lowercase hexadecimal Run wire identity.
fn opaque(value: &Value, prefix: &str, len: usize) -> bool {
    value
        .as_str()
        .and_then(|id| id.strip_prefix(prefix))
        .is_some_and(|body| {
            body.len() == len
                && body
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
        })
}

/// Resolves process authority and execution fences on one verified connection per read.
pub(crate) async fn process_read(
    path: &Path,
    broker_uid: Option<u32>,
    request: &ReadRequest,
) -> Result<Value, ReadError> {
    let output = match request.resource {
        Resource::RunProcesses => false,
        Resource::RunProcessOutput => true,
        _ => return Err(ReadError::invalid("method_denied")),
    };
    let params = &request.params;
    let pinned = output
        || params.get("expected_store_id").is_some()
        || params.get("expected_execution_ref").is_some();
    let agent = &params["agent_id"];
    let sequence = &params["sequence"];
    let bounded = |key: &str, max| {
        params
            .get(key)
            .is_none_or(|v| v.as_u64().is_some_and(|n| (1..=max).contains(&n)))
    };
    let valid = params.as_object().is_some_and(|p| {
        p.keys().all(|key| {
            matches!(
                key.as_str(),
                "agent_id" | "sequence" | "expected_store_id" | "expected_execution_ref"
            ) || if output {
                matches!(key.as_str(), "process_id" | "source_id" | "lines")
            } else {
                key == "limit"
            }
        })
    }) && agent
        .as_str()
        .is_some_and(|id| id.len() == 29 && id.is_ascii() && id.starts_with("ag-"))
        && bounded("sequence", u64::from(u32::MAX))
        && !sequence.is_null()
        && (!pinned
            || opaque(&params["expected_store_id"], "store_", 32)
                && opaque(&params["expected_execution_ref"], "ex1_", 64))
        && if output {
            opaque(&params["process_id"], "proc_", 64)
                && opaque(&params["source_id"], "src_", 64)
                && bounded("lines", 200)
        } else {
            bounded("limit", 64)
        };
    if !valid {
        return Err(ReadError::invalid("run_process_params"));
    }

    let method = request.resource.method();
    let mut stream = connect(path, broker_uid).await?;
    let caps = rpc(
        &mut stream,
        1,
        "capabilities",
        json!({"include_store_id":true}),
    )
    .await
    .map_err(|error| {
        if error.code == "run_store_capability_option" {
            ReadError::incompatible("run_process_unsupported")
        } else {
            error
        }
    })?;
    let capability = &caps["agent_processes"];
    if capability["version"] != 1
        || !capability["methods"]
            .as_array()
            .is_some_and(|methods| methods.iter().any(|entry| entry == method))
    {
        return Err(ReadError::incompatible("run_process_unsupported"));
    }
    let store = &caps["store_id"];
    if !opaque(store, "store_", 32) {
        return Err(ReadError::invalid("run_process_store"));
    }
    if pinned && &params["expected_store_id"] != store {
        return Err(ReadError::missing("run_process_stale"));
    }
    let mut selector = json!({"agent_id":agent,"sequence":sequence});
    if pinned {
        selector["execution_ref"] = params["expected_execution_ref"].clone();
    }
    let status = rpc(
        &mut stream,
        2,
        "status",
        json!({
            "version":1,"expected_store_id":store,"targets":[selector]
        }),
    )
    .await
    .map_err(|error| match error.code {
        "run_store_identity_mismatch" | "run_execution_changed" => {
            ReadError::missing("run_process_stale")
        }
        _ => error,
    })?;
    let item = &status["items"][0];
    let execution = &item["selected"]["execution_ref"];
    let expected_match = if pinned { "verified" } else { "unverified" };
    if status["version"] != 1
        || &status["store_id"] != store
        || !status["items"]
            .as_array()
            .is_some_and(|items| items.len() == 1)
        || &item["selector"]["agent_id"] != agent
        || &item["selector"]["sequence"] != sequence
        || item["selector"]["execution_ref"] != selector["execution_ref"]
        || &item["canonical_agent_id"] != agent
        || item["match"] != expected_match
        || &item["selected"]["sequence"] != sequence
        || !opaque(execution, "ex1_", 64)
        || pinned && execution != &params["expected_execution_ref"]
    {
        return Err(ReadError::missing("run_process_stale"));
    }

    let mut wire = params.clone();
    wire["version"] = json!(1);
    wire["expected_store_id"] = store.clone();
    wire["expected_execution_ref"] = execution.clone();
    let result = rpc(&mut stream, 3, method, wire).await?;
    if result["version"] != 1
        || &result["store_id"] != store
        || &result["agent_id"] != agent
        || &result["sequence"] != sequence
        || &result["execution_ref"] != execution
        || output
            && (result["process_id"] != params["process_id"]
                || result["source_id"] != params["source_id"])
    {
        return Err(ReadError::missing("run_process_stale"));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        os::unix::fs::{DirBuilderExt, PermissionsExt},
        path::PathBuf,
        time::Duration,
    };
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::UnixListener,
    };

    /// Removes only the private socket fixture owned by this test.
    struct Scratch(PathBuf);

    impl Drop for Scratch {
        /// Releases the fixture path on success, assertion failure or timeout.
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Requires discovery and status on the same connection, then exercises stale and denied results.
    #[tokio::test]
    async fn process_reads_use_one_verified_connection_and_require_correlated_fences() {
        let directory = PathBuf::from(std::env::var_os("TMPDIR").expect("test TMPDIR"))
            .join(format!("rp{}", std::process::id()));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&directory)
            .unwrap();
        let scratch = Scratch(directory);
        let socket = scratch.0.join("s");
        let listener = UnixListener::bind(&socket).unwrap();
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).unwrap();
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../packages/client/fixtures/run-processes-v1.json"
        ))
        .unwrap();
        let snapshot = fixture["snapshot"].clone();
        let store = &snapshot["store_id"];
        let agent = &snapshot["agent_id"];
        let sequence = &snapshot["sequence"];
        let execution = &snapshot["execution_ref"];
        let selector = json!({"agent_id":agent,"sequence":sequence});
        let request = ReadRequest {
            resource: Resource::RunProcesses,
            params: selector.clone(),
        };
        for mode in [
            "legacy",
            "stale_status",
            "stale_snapshot",
            "denied",
            "success",
        ] {
            let fake = async {
                let (stream, _) = listener.accept().await.unwrap();
                let mut stream = BufReader::new(stream);
                let mut line = String::new();
                stream.read_line(&mut line).await.unwrap();
                assert_eq!(
                    serde_json::from_str::<Value>(&line).unwrap(),
                    json!({
                        "jsonrpc":"2.0","id":1,"method":"capabilities","params":{"include_store_id":true}
                    })
                );
                let mut caps = json!({"store_id":store});
                if mode != "legacy" {
                    caps["agent_processes"] =
                        json!({"version":1,"methods":["agent_processes","agent_process_output"]});
                }
                respond(&mut stream, json!({"id":1,"result":caps})).await;
                line.clear();
                if mode == "legacy" {
                    assert_eq!(stream.read_line(&mut line).await.unwrap(), 0);
                    return;
                }
                stream.read_line(&mut line).await.unwrap();
                assert_eq!(
                    serde_json::from_str::<Value>(&line).unwrap(),
                    json!({
                        "jsonrpc":"2.0","id":2,"method":"status",
                        "params":{"version":1,"expected_store_id":store,"targets":[selector]}
                    })
                );
                let selected = if mode == "stale_status" {
                    json!(77)
                } else {
                    sequence.clone()
                };
                respond(&mut stream, json!({"id":2,"result":{
                    "version":1,"store_id":store,"items":[{"selector":selector, "canonical_agent_id":agent,
                        "match":"unverified","selected":{"sequence":selected,"execution_ref":execution}}]
                }})).await;
                line.clear();
                if mode == "stale_status" {
                    assert_eq!(stream.read_line(&mut line).await.unwrap(), 0);
                    return;
                }
                stream.read_line(&mut line).await.unwrap();
                assert_eq!(
                    serde_json::from_str::<Value>(&line).unwrap(),
                    json!({
                        "jsonrpc":"2.0","id":3,"method":"agent_processes","params":{
                            "version":1,"expected_store_id":store,"expected_execution_ref":execution,
                            "agent_id":agent,"sequence":sequence
                        }
                    })
                );
                let mut data = snapshot.clone();
                if mode == "stale_snapshot" {
                    data["sequence"] = json!(77);
                }
                let response = if mode == "denied" {
                    json!({"id":3,"error":{"code":-32000,"message":"owner_peer_required","data":{"code":"Unsupported"}}})
                } else {
                    json!({"id":3,"result":data})
                };
                respond(&mut stream, response).await;
            };
            let ((), observed) = tokio::time::timeout(Duration::from_secs(2), async {
                tokio::join!(fake, process_read(&socket, None, &request))
            })
            .await
            .expect("bounded fixture read");
            match mode {
                "success" => assert_eq!(observed.unwrap(), snapshot),
                "legacy" => assert_eq!(observed.unwrap_err().code, "run_process_unsupported"),
                "denied" => assert_eq!(observed.unwrap_err().code, "run_process_denied"),
                _ => assert_eq!(observed.unwrap_err().code, "run_process_stale"),
            }
        }
    }

    /// Writes one correlated object using Run's NDJSON version marker.
    async fn respond(stream: &mut BufReader<tokio::net::UnixStream>, mut reply: Value) {
        reply["jsonrpc"] = json!("2.0");
        stream
            .get_mut()
            .write_all(format!("{reply}\n").as_bytes())
            .await
            .unwrap();
    }
}
