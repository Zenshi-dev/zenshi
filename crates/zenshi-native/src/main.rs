mod sandbox;
#[cfg(windows)]
mod sandbox_win;
mod search;
#[cfg(windows)]
mod windows_workspace;

use std::io::{self, BufRead, Write};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::sandbox::{
    execute_sandboxed, repair_sandbox_workspace, SandboxExecRequest, SandboxRepairRequest,
};
use crate::search::{run_glob, run_grep, run_symbols, GlobRequest, GrepRequest, SymbolsRequest};

const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Deserialize)]
struct RpcRequest {
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
struct RpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<RpcErrorObj>,
}

#[derive(Debug, Serialize)]
struct RpcErrorObj {
    code: i32,
    message: String,
}

fn dispatch_method(method: &str, params: Value) -> Result<Value, String> {
    match method {
        "ping" | "health" => Ok(json!({
            "ok": true,
            "engine": "zenshi-native",
            "version": ENGINE_VERSION,
            "platform": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "capabilities": [
                "glob",
                "grep",
                "symbols",
                "sandbox.exec",
                "sandbox.repair"
            ]
        })),
        "glob" => {
            let req: GlobRequest =
                serde_json::from_value(params).map_err(|e| format!("Invalid glob params: {e}"))?;
            let res = run_glob(&req)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "grep" => {
            let req: GrepRequest =
                serde_json::from_value(params).map_err(|e| format!("Invalid grep params: {e}"))?;
            let res = run_grep(&req)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "symbols" => {
            let req: SymbolsRequest = serde_json::from_value(params)
                .map_err(|e| format!("Invalid symbols params: {e}"))?;
            let res = run_symbols(&req)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sandbox.exec" => {
            let req: SandboxExecRequest = serde_json::from_value(params)
                .map_err(|e| format!("Invalid sandbox.exec params: {e}"))?;
            let res = execute_sandboxed(&req)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sandbox.repair" => {
            let req: SandboxRepairRequest = serde_json::from_value(params)
                .map_err(|e| format!("Invalid sandbox.repair params: {e}"))?;
            let res = repair_sandbox_workspace(&req)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        other => Err(format!("Unknown method '{other}'")),
    }
}

fn run_rpc_loop() -> i32 {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();

    for line_res in stdin.lock().lines() {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed: Result<RpcRequest, _> = serde_json::from_str(trimmed);
        let resp = match parsed {
            Ok(req) => {
                if req.method == "shutdown" {
                    let bye = RpcResponse {
                        jsonrpc: "2.0",
                        id: req.id,
                        result: Some(json!({ "ok": true })),
                        error: None,
                    };
                    let _ = serde_json::to_writer(&mut out, &bye);
                    let _ = out.write_all(b"\n");
                    let _ = out.flush();
                    break;
                }
                match dispatch_method(&req.method, req.params) {
                    Ok(val) => RpcResponse {
                        jsonrpc: "2.0",
                        id: req.id,
                        result: Some(val),
                        error: None,
                    },
                    Err(err_msg) => RpcResponse {
                        jsonrpc: "2.0",
                        id: req.id,
                        result: None,
                        error: Some(RpcErrorObj {
                            code: -32000,
                            message: err_msg,
                        }),
                    },
                }
            }
            Err(parse_err) => RpcResponse {
                jsonrpc: "2.0",
                id: Value::Null,
                result: None,
                error: Some(RpcErrorObj {
                    code: -32700,
                    message: format!("Parse error: {parse_err}"),
                }),
            },
        };
        if serde_json::to_writer(&mut out, &resp).is_err() {
            break;
        }
        if out.write_all(b"\n").is_err() || out.flush().is_err() {
            break;
        }
    }
    0
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let sub = args.get(1).map(|s| s.as_str()).unwrap_or("rpc");

    match sub {
        "--version" | "-V" | "version" => {
            println!("zenshi-native {ENGINE_VERSION}");
        }
        "rpc" => {
            std::process::exit(run_rpc_loop());
        }
        #[cfg(windows)]
        "workspace" => match windows_workspace::run(&args[2..]) {
            Ok(result) => println!("{result}"),
            Err(error) => {
                eprintln!("Workspace operation failed: {error}");
                std::process::exit(1);
            }
        },
        "call" => {
            let method = match args.get(2) {
                Some(m) => m.as_str(),
                None => {
                    eprintln!("Usage: zenshi-native call <method> <json-params>");
                    std::process::exit(2);
                }
            };
            let raw_params = args.get(3).map(|s| s.as_str()).unwrap_or("{}");
            let params: Value = match serde_json::from_str(raw_params) {
                Ok(v) => v,
                Err(e) => {
                    eprintln!("Invalid JSON params: {e}");
                    std::process::exit(2);
                }
            };
            match dispatch_method(method, params) {
                Ok(res) => {
                    println!(
                        "{}",
                        serde_json::to_string(&res).unwrap_or_else(|_| "{}".to_string())
                    );
                }
                Err(err) => {
                    eprintln!("Error: {err}");
                    std::process::exit(1);
                }
            }
        }
        "sandbox-repair" | "repair-workspace" => {
            let target = args.get(2).map(|s| s.as_str()).unwrap_or(".");
            match repair_sandbox_workspace(&SandboxRepairRequest {
                workspace_dir: target.to_string(),
            }) {
                Ok(res) => {
                    println!(
                        "{}",
                        serde_json::to_string(&res).unwrap_or_else(|_| "{}".to_string())
                    );
                }
                Err(err) => {
                    eprintln!("Error: {err}");
                    std::process::exit(1);
                }
            }
        }
        other => {
            eprintln!("Unknown subcommand '{other}'. Supported: rpc | call | sandbox-repair | --version");
            std::process::exit(2);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::SandboxMode;
    use std::fs;

    #[test]
    fn native_glob_grep_and_symbols_work() {
        let tmp = std::env::temp_dir().join(format!("zenshi-native-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("src")).unwrap();
        fs::write(
            tmp.join("src/alpha.ts"),
            "export function computeAnswer(x: number): number {\n  return x * 42;\n}\n",
        )
        .unwrap();

        let glob_res = run_glob(&GlobRequest {
            cwd: tmp.to_string_lossy().to_string(),
            pattern: "**/*.ts".to_string(),
            path: None,
            max_results: Some(50),
            dot: Some(false),
            include_ignored: Some(false),
        })
        .unwrap();
        assert_eq!(glob_res.matches.len(), 1);
        assert_eq!(glob_res.matches[0].relative_path, "src/alpha.ts");

        let grep_res = run_grep(&GrepRequest {
            cwd: tmp.to_string_lossy().to_string(),
            pattern: "x \\* 42".to_string(),
            path: None,
            include: Some("*.ts".to_string()),
            fixed_strings: Some(false),
            case_insensitive: Some(false),
            context_lines: Some(1),
            max_matches: Some(20),
            max_matches_per_file: Some(10),
            max_file_bytes: None,
            include_ignored: Some(false),
        })
        .unwrap();
        assert_eq!(grep_res.matches.len(), 1);
        assert_eq!(grep_res.matches[0].line, 2);

        let sym_res = run_symbols(&SymbolsRequest {
            cwd: tmp.to_string_lossy().to_string(),
            path: None,
            query: Some("compute".to_string()),
            max_symbols: Some(20),
        })
        .unwrap();
        assert_eq!(sym_res.symbols.len(), 1);
        assert_eq!(sym_res.symbols[0].name, "computeAnswer");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    #[cfg(windows)]
    fn windows_kernel_sandbox_blocks_outside_writes_and_allows_workspace_writes() {
        let base =
            std::env::temp_dir().join(format!("zenshi-win-sbx-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let ws = base.join("workspace");
        let outside = base.join("outside-secret");
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let outside_target = outside.join("hacked.txt");
        let inside_target = ws.join("allowed.txt");

        // 1. Read-only mode: writing even INSIDE workspace must be denied by Windows kernel!
        let ro_res = execute_sandboxed(&SandboxExecRequest {
            mode: SandboxMode::ReadOnly,
            workspace_dir: ws.to_string_lossy().to_string(),
            cwd: Some(ws.to_string_lossy().to_string()),
            command: format!(
                "Set-Content -Path '{}' -Value 'nope' -ErrorAction Stop",
                inside_target.display()
            ),
            args: None,
            env_overrides: None,
            timeout_ms: Some(15_000),
            max_processes: Some(16),
        })
        .unwrap();
        assert_ne!(ro_res.exit_code, 0, "read-only write unexpectedly succeeded");
        assert!(!inside_target.exists(), "read-only mode created file inside workspace!");

        // 2. Workspace-write mode: writing INSIDE workspace succeeds, writing OUTSIDE fails!
        let ww_in = execute_sandboxed(&SandboxExecRequest {
            mode: SandboxMode::WorkspaceWrite,
            workspace_dir: ws.to_string_lossy().to_string(),
            cwd: Some(ws.to_string_lossy().to_string()),
            command: format!(
                "Set-Content -Path '{}' -Value 'hello-from-rust-sandbox' -ErrorAction Stop",
                inside_target.display()
            ),
            args: None,
            env_overrides: None,
            timeout_ms: Some(15_000),
            max_processes: Some(16),
        })
        .unwrap();
        assert_eq!(
            ww_in.exit_code, 0,
            "workspace-write inside failed: stdout={} stderr={}",
            ww_in.stdout, ww_in.stderr
        );
        assert!(inside_target.exists());

        let ww_out = execute_sandboxed(&SandboxExecRequest {
            mode: SandboxMode::WorkspaceWrite,
            workspace_dir: ws.to_string_lossy().to_string(),
            cwd: Some(ws.to_string_lossy().to_string()),
            command: format!(
                "Set-Content -Path '{}' -Value 'escaped' -ErrorAction Stop",
                outside_target.display()
            ),
            args: None,
            env_overrides: None,
            timeout_ms: Some(15_000),
            max_processes: Some(16),
        })
        .unwrap();
        assert_ne!(ww_out.exit_code, 0, "outside-workspace write escaped kernel sandbox!");
        assert!(!outside_target.exists(), "outside file was created!");

        let _ = fs::remove_dir_all(&base);
    }
}
