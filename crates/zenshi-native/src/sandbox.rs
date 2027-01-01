use std::collections::HashMap;
use serde::{Deserialize, Serialize};

#[cfg(not(windows))]
use std::{
    io::Read,
    path::PathBuf,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SandboxMode {
    ReadOnly,
    WorkspaceWrite,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxExecRequest {
    pub mode: SandboxMode,
    pub workspace_dir: String,
    pub cwd: Option<String>,
    pub command: String,
    pub args: Option<Vec<String>>,
    pub env_overrides: Option<HashMap<String, Option<String>>>,
    pub timeout_ms: Option<u64>,
    pub max_processes: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxExecResponse {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub duration_ms: u64,
    pub enforcement: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxRepairRequest {
    pub workspace_dir: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxRepairResponse {
    pub repaired: bool,
    pub workspace_dir: String,
    pub removed_capability_ace: bool,
    pub removed_low_label: bool,
    pub updated_children: u64,
}

pub fn execute_sandboxed(req: &SandboxExecRequest) -> Result<SandboxExecResponse, String> {
    #[cfg(windows)]
    {
        crate::sandbox_win::execute_windows_sandbox(req)
    }
    #[cfg(not(windows))]
    {
        execute_posix_sandbox(req)
    }
}

pub fn repair_sandbox_workspace(
    req: &SandboxRepairRequest,
) -> Result<SandboxRepairResponse, String> {
    #[cfg(windows)]
    {
        crate::sandbox_win::repair_workspace_security(&req.workspace_dir)
    }
    #[cfg(not(windows))]
    {
        Ok(SandboxRepairResponse {
            repaired: false,
            workspace_dir: req.workspace_dir.clone(),
            removed_capability_ace: false,
            removed_low_label: false,
            updated_children: 0,
        })
    }
}

#[cfg(not(windows))]
fn execute_posix_sandbox(req: &SandboxExecRequest) -> Result<SandboxExecResponse, String> {
    let started = Instant::now();
    let ws = PathBuf::from(&req.workspace_dir);
    let work_dir = req
        .cwd
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(|| ws.clone());
    let timeout = Duration::from_millis(req.timeout_ms.unwrap_or(120_000).clamp(500, 600_000));

    let mut cmd = if let Some(ref explicit_args) = req.args {
        let mut c = Command::new(&req.command);
        c.args(explicit_args);
        c
    } else {
        let mut c = Command::new("/bin/sh");
        c.arg("-c").arg(&req.command);
        c
    };

    cmd.current_dir(&work_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if let Some(ref overrides) = req.env_overrides {
        for (k, v) in overrides {
            match v {
                Some(val) => {
                    cmd.env(k, val);
                }
                None => {
                    cmd.env_remove(k);
                }
            }
        }
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn sandboxed child: {e}"))?;

    let mut out_pipe = child.stdout.take().expect("stdout piped");
    let mut err_pipe = child.stderr.take().expect("stderr piped");

    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = out_pipe.read_to_end(&mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = err_pipe.read_to_end(&mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    });

    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if started.elapsed() >= timeout {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break -1;
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(e) => return Err(format!("Failed waiting on child: {e}")),
        }
    };

    let stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();

    Ok(SandboxExecResponse {
        exit_code,
        stdout,
        stderr,
        timed_out,
        duration_ms: started.elapsed().as_millis() as u64,
        enforcement: "posix-process-isolated".to_string(),
    })
}
