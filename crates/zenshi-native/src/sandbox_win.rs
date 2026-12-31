#![cfg(windows)]

use std::ffi::c_void;
use std::fs;
use std::io::Read;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::FromRawHandle;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::slice;
use std::thread;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, SetHandleInformation, ERROR_SUCCESS, FALSE,
    HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, STILL_ACTIVE, TRUE, WAIT_OBJECT_0,
    WAIT_TIMEOUT,
};
use windows_sys::Win32::Security::Authorization::{
    GetNamedSecurityInfoW, SetEntriesInAclW, SetNamedSecurityInfoW, EXPLICIT_ACCESS_W,
    GRANT_ACCESS, NO_MULTIPLE_TRUSTEE, REVOKE_ACCESS, SE_FILE_OBJECT, TRUSTEE_IS_SID,
    TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
};
use windows_sys::Win32::Security::{
    AddMandatoryAce, CopySid, CreateRestrictedToken, CreateWellKnownSid, GetAclInformation,
    GetAce, GetLengthSid, GetSidSubAuthority, GetTokenInformation,
    InitializeAcl, InitializeSid, IsValidSid, SetTokenInformation,
    WinLowLabelSid, WinWorldSid, ACL, ACL_REVISION, ACL_SIZE_INFORMATION, ACE_HEADER,
    CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, DISABLE_MAX_PRIVILEGE,
    LABEL_SECURITY_INFORMATION, OBJECT_INHERIT_ACE, SECURITY_ATTRIBUTES,
    SID_AND_ATTRIBUTES, SID_IDENTIFIER_AUTHORITY, SUB_CONTAINERS_AND_OBJECTS_INHERIT,
    TOKEN_ADJUST_DEFAULT, TOKEN_ASSIGN_PRIMARY, TOKEN_DEFAULT_DACL, TOKEN_DUPLICATE,
    TOKEN_GROUPS, TOKEN_MANDATORY_LABEL, TOKEN_QUERY, TokenDefaultDacl, TokenGroups,
    TokenIntegrityLevel, WRITE_RESTRICTED,
};
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_ALL_ACCESS, FILE_GENERIC_WRITE, SYNCHRONIZE,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Memory::{LocalAlloc, LPTR};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CreateProcessAsUserW, GetCurrentProcessId, GetExitCodeProcess, OpenProcess,
    OpenProcessToken, ResumeThread, WaitForSingleObject, CREATE_SUSPENDED,
    CREATE_UNICODE_ENVIRONMENT, PROCESS_INFORMATION, PROCESS_QUERY_INFORMATION,
    STARTF_USESTDHANDLES, STARTUPINFOW,
};

use crate::sandbox::{SandboxExecRequest, SandboxExecResponse, SandboxMode};

const SYSTEM_MANDATORY_LABEL_NO_WRITE_UP: u32 = 0x0000_0001;

const SECURITY_MAX_SID_SIZE: usize = 68;
const SE_GROUP_LOGON_ID: u32 = 0xC000_0000;
const SE_GROUP_INTEGRITY: u32 = 0x0000_0020;
const FILE_DELETE_CHILD_RIGHT: u32 = 0x0000_0040;
const STANDARD_RIGHTS_WRITE_MASK: u32 = 0x0002_0000 | 0x0004_0000 | 0x0008_0000; // READ_CONTROL/WRITE_DAC/WRITE_OWNER guard
const CAPABILITY_WRITE_MASK: u32 =
    (FILE_GENERIC_WRITE | DELETE | FILE_DELETE_CHILD_RIGHT | SYNCHRONIZE)
        & !(0x0004_0000 | 0x0008_0000); // Explicitly strip WRITE_DAC (0x40000) & WRITE_OWNER (0x80000)

struct OwnedHandle(HANDLE);
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

struct OwnedLocalPtr(*mut c_void);
impl Drop for OwnedLocalPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
}

fn to_wide_null(s: &str) -> Vec<u16> {
    std::ffi::OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn strip_verbatim_prefix(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p.to_path_buf()
    }
}

fn canonical_clean_path(raw: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(raw);
    let canon = fs::canonicalize(&p)
        .map_err(|e| format!("Failed to canonicalize path '{}': {e}", raw))?;
    Ok(strip_verbatim_prefix(&canon))
}

/// Build deterministic custom capability SID `S-1-4-<d0>-<d1>` (or `S-1-4-<d0>-<d1>-1` for temp).
fn derive_capability_sid(seed_domain: &str, canonical_path: &Path, is_temp: bool) -> Result<Vec<u8>, String> {
    let mut hasher = Sha256::new();
    hasher.update(seed_domain.as_bytes());
    hasher.update(b"\0");
    hasher.update(canonical_path.to_string_lossy().to_lowercase().as_bytes());
    let digest = hasher.finalize();

    let raw0 = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]);
    let raw1 = u32::from_le_bytes([digest[4], digest[5], digest[6], digest[7]]);
    let cap_mod: u32 = (1u32 << 30) - 1;
    let d0 = (raw0 % cap_mod) + 1;
    let d1 = (raw1 % cap_mod) + 1;

    let mut sid_buf = vec![0u8; SECURITY_MAX_SID_SIZE];
    let auth = SID_IDENTIFIER_AUTHORITY {
        Value: [0, 0, 0, 0, 0, 4], // S-1-4 Non-unique capability authority
    };
    let sub_count: u8 = if is_temp { 3 } else { 2 };
    unsafe {
        if InitializeSid(sid_buf.as_mut_ptr() as *mut c_void, &auth, sub_count) == FALSE {
            return Err(format!("InitializeSid failed: {}", GetLastError()));
        }
        *GetSidSubAuthority(sid_buf.as_mut_ptr() as *mut c_void, 0) = d0;
        *GetSidSubAuthority(sid_buf.as_mut_ptr() as *mut c_void, 1) = d1;
        if is_temp {
            *GetSidSubAuthority(sid_buf.as_mut_ptr() as *mut c_void, 2) = 1;
        }
        if IsValidSid(sid_buf.as_mut_ptr() as *mut c_void) == FALSE {
            return Err("Derived capability SID is invalid".to_string());
        }
        let len = GetLengthSid(sid_buf.as_mut_ptr() as *mut c_void) as usize;
        sid_buf.truncate(len);
    }
    Ok(sid_buf)
}

fn create_well_known_sid_bytes(kind: i32) -> Result<Vec<u8>, String> {
    let mut buf = vec![0u8; SECURITY_MAX_SID_SIZE];
    let mut sz = SECURITY_MAX_SID_SIZE as u32;
    unsafe {
        if CreateWellKnownSid(kind, null_mut(), buf.as_mut_ptr() as *mut c_void, &mut sz) == FALSE {
            return Err(format!("CreateWellKnownSid({kind}) failed: {}", GetLastError()));
        }
        if IsValidSid(buf.as_mut_ptr() as *mut c_void) == FALSE {
            return Err(format!("WellKnownSid({kind}) invalid"));
        }
        let len = GetLengthSid(buf.as_mut_ptr() as *mut c_void) as usize;
        buf.truncate(len);
    }
    Ok(buf)
}

fn extract_logon_sid(token: HANDLE) -> Result<Option<Vec<u8>>, String> {
    let mut needed: u32 = 0;
    unsafe {
        let _ = GetTokenInformation(token, TokenGroups, null_mut(), 0, &mut needed);
        if needed == 0 {
            return Ok(None);
        }
        let mut buf = vec![0u8; needed as usize];
        if GetTokenInformation(
            token,
            TokenGroups,
            buf.as_mut_ptr() as *mut c_void,
            needed,
            &mut needed,
        ) == FALSE
        {
            return Err(format!("GetTokenInformation(TokenGroups) failed: {}", GetLastError()));
        }
        let groups = &*(buf.as_ptr() as *const TOKEN_GROUPS);
        let slice = slice::from_raw_parts(groups.Groups.as_ptr(), groups.GroupCount as usize);
        for entry in slice {
            if (entry.Attributes & SE_GROUP_LOGON_ID) == SE_GROUP_LOGON_ID && !entry.Sid.is_null() {
                let len = GetLengthSid(entry.Sid) as usize;
                let mut out = vec![0u8; len];
                if CopySid(len as u32, out.as_mut_ptr() as *mut c_void, entry.Sid) == FALSE {
                    return Err(format!("CopySid(LogonSID) failed: {}", GetLastError()));
                }
                return Ok(Some(out));
            }
        }
    }
    Ok(None)
}

unsafe fn sid_bytes_equal(sid_ptr: *mut c_void, expected: &[u8]) -> bool {
    if sid_ptr.is_null() || unsafe { IsValidSid(sid_ptr) } == FALSE {
        return false;
    }
    let len = unsafe { GetLengthSid(sid_ptr) } as usize;
    if len != expected.len() {
        return false;
    }
    let raw = unsafe { slice::from_raw_parts(sid_ptr as *const u8, len) };
    raw == expected
}

/// Check if target directory already carries our exact capability allow ACE + Low Mandatory Label SACL
/// so repeated commands in the same workspace skip redundant NTFS tree propagation!
fn check_standing_grant_and_low_label(
    dir_wide: &[u16],
    cap_sid: &[u8],
    low_sid: &[u8],
) -> bool {
    let mut dacl: *mut ACL = null_mut();
    let mut sacl: *mut ACL = null_mut();
    let mut sd: *mut c_void = null_mut();
    unsafe {
        let rc = GetNamedSecurityInfoW(
            dir_wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut dacl,
            &mut sacl,
            &mut sd,
        );
        if rc != ERROR_SUCCESS {
            return false;
        }
        let _sd_guard = OwnedLocalPtr(sd);

        let mut has_cap_ace = false;
        if !dacl.is_null() {
            let mut info = ACL_SIZE_INFORMATION {
                AceCount: 0,
                AclBytesInUse: 0,
                AclBytesFree: 0,
            };
            if GetAclInformation(
                dacl,
                &mut info as *mut _ as *mut c_void,
                std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
                2, // AclSizeInformation
            ) == TRUE
            {
                for i in 0..info.AceCount {
                    let mut ace_ptr: *mut c_void = null_mut();
                    if GetAce(dacl, i, &mut ace_ptr) == TRUE && !ace_ptr.is_null() {
                        let hdr = &*(ace_ptr as *const ACE_HEADER);
                        // ACCESS_ALLOWED_ACE_TYPE == 0
                        if hdr.AceType == 0
                            && (hdr.AceFlags & (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE) as u8)
                                == (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE) as u8
                        {
                            let mask = *((ace_ptr as *const u8).add(4) as *const u32);
                            let sid_start = (ace_ptr as *mut u8).add(8) as *mut c_void;
                            if (mask & CAPABILITY_WRITE_MASK) == CAPABILITY_WRITE_MASK
                                && sid_bytes_equal(sid_start, cap_sid)
                            {
                                has_cap_ace = true;
                                break;
                            }
                        }
                    }
                }
            }
        }

        let mut has_low_label = false;
        if !sacl.is_null() {
            let mut info = ACL_SIZE_INFORMATION {
                AceCount: 0,
                AclBytesInUse: 0,
                AclBytesFree: 0,
            };
            if GetAclInformation(
                sacl,
                &mut info as *mut _ as *mut c_void,
                std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
                2,
            ) == TRUE
            {
                for i in 0..info.AceCount {
                    let mut ace_ptr: *mut c_void = null_mut();
                    if GetAce(sacl, i, &mut ace_ptr) == TRUE && !ace_ptr.is_null() {
                        let hdr = &*(ace_ptr as *const ACE_HEADER);
                        // SYSTEM_MANDATORY_LABEL_ACE_TYPE == 0x11 (17)
                        if hdr.AceType == 0x11 {
                            let sid_start = (ace_ptr as *mut u8).add(8) as *mut c_void;
                            if sid_bytes_equal(sid_start, low_sid) {
                                has_low_label = true;
                                break;
                            }
                        }
                    }
                }
            }
        }

        has_cap_ace && has_low_label
    }
}

/// Grant capability SID write/delete access (stripping `WRITE_DAC` & `WRITE_OWNER`) + Low Mandatory Label SACL
/// onto `target_dir` so a Low-Integrity `WRITE_RESTRICTED` token can mutate files strictly inside `target_dir`.
fn apply_directory_capability_grant(
    target_dir: &Path,
    cap_sid: &[u8],
    low_sid: &[u8],
) -> Result<(), String> {
    let dir_str = target_dir.to_string_lossy();
    let mut dir_wide = to_wide_null(&dir_str);

    if check_standing_grant_and_low_label(&dir_wide, cap_sid, low_sid) {
        return Ok(());
    }

    unsafe {
        let mut old_dacl: *mut ACL = null_mut();
        let mut sd: *mut c_void = null_mut();
        let rc = GetNamedSecurityInfoW(
            dir_wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut old_dacl,
            null_mut(),
            &mut sd,
        );
        if rc != ERROR_SUCCESS {
            return Err(format!(
                "GetNamedSecurityInfoW('{}') failed with error {}",
                target_dir.display(),
                rc
            ));
        }
        let _sd_guard = OwnedLocalPtr(sd);

        let ea = EXPLICIT_ACCESS_W {
            grfAccessPermissions: CAPABILITY_WRITE_MASK & !STANDARD_RIGHTS_WRITE_MASK | 0x0002_0000,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: SUB_CONTAINERS_AND_OBJECTS_INHERIT,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: cap_sid.as_ptr() as *mut u16,
            },
        };

        let mut new_dacl: *mut ACL = null_mut();
        let acl_rc = SetEntriesInAclW(1, &ea, old_dacl, &mut new_dacl);
        if acl_rc != ERROR_SUCCESS {
            return Err(format!("SetEntriesInAclW failed with error {acl_rc}"));
        }
        let _new_dacl_guard = OwnedLocalPtr(new_dacl as *mut c_void);

        // Build Low Mandatory Label SACL
        let sacl_bytes: usize = 128;
        let sacl_mem = LocalAlloc(LPTR, sacl_bytes) as *mut ACL;
        if sacl_mem.is_null() {
            return Err("LocalAlloc for SACL failed".to_string());
        }
        let _sacl_guard = OwnedLocalPtr(sacl_mem as *mut c_void);
        if InitializeAcl(sacl_mem, sacl_bytes as u32, ACL_REVISION) == FALSE {
            return Err(format!("InitializeAcl failed: {}", GetLastError()));
        }
        if AddMandatoryAce(
            sacl_mem,
            ACL_REVISION,
            SUB_CONTAINERS_AND_OBJECTS_INHERIT,
            SYSTEM_MANDATORY_LABEL_NO_WRITE_UP,
            low_sid.as_ptr() as *mut c_void,
        ) == FALSE
        {
            return Err(format!("AddMandatoryAce failed: {}", GetLastError()));
        }

        let set_rc = SetNamedSecurityInfoW(
            dir_wide.as_mut_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            new_dacl,
            sacl_mem,
        );
        if set_rc != ERROR_SUCCESS {
            return Err(format!(
                "SetNamedSecurityInfoW('{}') failed with error {}",
                target_dir.display(),
                set_rc
            ));
        }
    }
    Ok(())
}

fn revoke_temp_grant(temp_dir: &Path, temp_sid: &[u8]) {
    let mut dir_wide = to_wide_null(&temp_dir.to_string_lossy());
    unsafe {
        let mut old_dacl: *mut ACL = null_mut();
        let mut sd: *mut c_void = null_mut();
        if GetNamedSecurityInfoW(
            dir_wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut old_dacl,
            null_mut(),
            &mut sd,
        ) != ERROR_SUCCESS
        {
            return;
        }
        let _sd_guard = OwnedLocalPtr(sd);
        let ea = EXPLICIT_ACCESS_W {
            grfAccessPermissions: 0,
            grfAccessMode: REVOKE_ACCESS,
            grfInheritance: 0,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: temp_sid.as_ptr() as *mut u16,
            },
        };
        let mut new_dacl: *mut ACL = null_mut();
        if SetEntriesInAclW(1, &ea, old_dacl, &mut new_dacl) == ERROR_SUCCESS {
            let _dacl_guard = OwnedLocalPtr(new_dacl as *mut c_void);
            let _ = SetNamedSecurityInfoW(
                dir_wide.as_mut_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                new_dacl,
                null_mut(),
            );
        }
    }
}

fn patch_token_default_dacl(token: HANDLE, grant_sid: &[u8]) -> Result<(), String> {
    unsafe {
        let mut needed: u32 = 0;
        let _ = GetTokenInformation(token, TokenDefaultDacl, null_mut(), 0, &mut needed);
        if needed == 0 {
            return Ok(());
        }
        let mut buf = vec![0u8; needed as usize];
        if GetTokenInformation(
            token,
            TokenDefaultDacl,
            buf.as_mut_ptr() as *mut c_void,
            needed,
            &mut needed,
        ) == FALSE
        {
            return Err(format!(
                "GetTokenInformation(TokenDefaultDacl) failed: {}",
                GetLastError()
            ));
        }
        let cur = &*(buf.as_ptr() as *const TOKEN_DEFAULT_DACL);
        let ea = EXPLICIT_ACCESS_W {
            grfAccessPermissions: FILE_ALL_ACCESS,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: 0,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: grant_sid.as_ptr() as *mut u16,
            },
        };
        let mut new_dacl: *mut ACL = null_mut();
        let rc = SetEntriesInAclW(1, &ea, cur.DefaultDacl, &mut new_dacl);
        if rc != ERROR_SUCCESS {
            return Err(format!("SetEntriesInAclW(TokenDefaultDacl) failed: {rc}"));
        }
        let _dacl_guard = OwnedLocalPtr(new_dacl as *mut c_void);
        let next = TOKEN_DEFAULT_DACL {
            DefaultDacl: new_dacl,
        };
        if SetTokenInformation(
            token,
            TokenDefaultDacl,
            &next as *const _ as *const c_void,
            std::mem::size_of::<TOKEN_DEFAULT_DACL>() as u32,
        ) == FALSE
        {
            return Err(format!(
                "SetTokenInformation(TokenDefaultDacl) failed: {}",
                GetLastError()
            ));
        }
    }
    Ok(())
}

fn build_restricted_sandbox_token(
    restricting_sids: &[Vec<u8>],
    low_label_sid: &[u8],
    default_dacl_sid: &[u8],
) -> Result<OwnedHandle, String> {
    unsafe {
        let proc_handle = OpenProcess(PROCESS_QUERY_INFORMATION, FALSE, GetCurrentProcessId());
        if proc_handle.is_null() {
            return Err(format!("OpenProcess(self) failed: {}", GetLastError()));
        }
        let _proc_guard = OwnedHandle(proc_handle);

        let mut base_token: HANDLE = null_mut();
        if OpenProcessToken(
            proc_handle,
            TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ADJUST_DEFAULT | TOKEN_ASSIGN_PRIMARY,
            &mut base_token,
        ) == FALSE
        {
            return Err(format!("OpenProcessToken failed: {}", GetLastError()));
        }
        let _base_guard = OwnedHandle(base_token);

        let sid_attrs: Vec<SID_AND_ATTRIBUTES> = restricting_sids
            .iter()
            .map(|s| SID_AND_ATTRIBUTES {
                Sid: s.as_ptr() as *mut c_void,
                Attributes: 0,
            })
            .collect();

        let mut restricted_token: HANDLE = null_mut();
        if CreateRestrictedToken(
            base_token,
            DISABLE_MAX_PRIVILEGE | WRITE_RESTRICTED,
            0,
            null(),
            0,
            null(),
            sid_attrs.len() as u32,
            sid_attrs.as_ptr(),
            &mut restricted_token,
        ) == FALSE
        {
            return Err(format!("CreateRestrictedToken failed: {}", GetLastError()));
        }
        let token_guard = OwnedHandle(restricted_token);

        let mandatory_label = TOKEN_MANDATORY_LABEL {
            Label: SID_AND_ATTRIBUTES {
                Sid: low_label_sid.as_ptr() as *mut c_void,
                Attributes: SE_GROUP_INTEGRITY,
            },
        };
        let label_len =
            std::mem::size_of::<TOKEN_MANDATORY_LABEL>() as u32 + low_label_sid.len() as u32;
        if SetTokenInformation(
            token_guard.0,
            TokenIntegrityLevel,
            &mandatory_label as *const _ as *const c_void,
            label_len,
        ) == FALSE
        {
            return Err(format!(
                "SetTokenInformation(TokenIntegrityLevel=Low) failed: {}",
                GetLastError()
            ));
        }

        patch_token_default_dacl(token_guard.0, default_dacl_sid)?;
        Ok(token_guard)
    }
}

fn quote_win_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains(&[' ', '\t', '\n', '\x0b', '"'][..]) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            out.push_str(&"\\".repeat(backslashes * 2 + 1));
            out.push('"');
            backslashes = 0;
        } else {
            if backslashes > 0 {
                out.push_str(&"\\".repeat(backslashes));
                backslashes = 0;
            }
            out.push(ch);
        }
    }
    if backslashes > 0 {
        out.push_str(&"\\".repeat(backslashes * 2));
    }
    out.push('"');
    out
}

fn build_unicode_env_block(
    private_temp: &Path,
    overrides: Option<&std::collections::HashMap<String, Option<String>>>,
) -> Vec<u16> {
    let mut map: std::collections::BTreeMap<String, (String, String)> =
        std::collections::BTreeMap::new();
    for (k, v) in std::env::vars() {
        map.insert(k.to_uppercase(), (k, v));
    }

    let temp_str = private_temp.to_string_lossy().to_string();
    for tk in ["TEMP", "TMP", "TMPDIR"] {
        map.insert(tk.to_string(), (tk.to_string(), temp_str.clone()));
    }
    map.insert(
        "POWERSHELL_TELEMETRY_OPTOUT".to_string(),
        ("POWERSHELL_TELEMETRY_OPTOUT".to_string(), "1".to_string()),
    );

    if let Some(ovr) = overrides {
        for (k, val_opt) in ovr {
            let upper = k.to_uppercase();
            // Never allow overriding TEMP/TMP outside our isolated capability temp dir
            if upper == "TEMP" || upper == "TMP" || upper == "TMPDIR" {
                continue;
            }
            match val_opt {
                Some(v) => {
                    map.insert(upper, (k.clone(), v.clone()));
                }
                None => {
                    map.remove(&upper);
                }
            }
        }
    }

    let mut block = Vec::new();
    for (_upper, (orig_k, v)) in map {
        let entry = format!("{orig_k}={v}");
        block.extend(std::ffi::OsStr::new(&entry).encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}

fn drain_pipe_raw(pipe_read_raw: usize) -> String {
    let mut file = unsafe { fs::File::from_raw_handle(pipe_read_raw as *mut c_void) };
    let mut out = Vec::new();
    let _ = file.read_to_end(&mut out);
    String::from_utf8_lossy(&out).into_owned()
}

pub fn execute_windows_sandbox(req: &SandboxExecRequest) -> Result<SandboxExecResponse, String> {
    let started = Instant::now();
    let workspace_path = canonical_clean_path(&req.workspace_dir)?;
    let work_dir = match &req.cwd {
        Some(c) if !c.trim().is_empty() => canonical_clean_path(c)?,
        _ => workspace_path.clone(),
    };
    let timeout_ms = req.timeout_ms.unwrap_or(120_000).clamp(500, 600_000);
    let max_procs = req.max_processes.unwrap_or(64).clamp(2, 512);

    // Create disjoint private temp directory outside workspace (nested inside caller-supplied sandbox TEMP root if provided)
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let custom_temp_root = req.env_overrides.as_ref().and_then(|env_map| {
        for (k, val_opt) in env_map {
            let upper = k.to_uppercase();
            if upper == "TEMP" || upper == "TMP" || upper == "TMPDIR" {
                if let Some(val) = val_opt {
                    let trimmed = val.trim();
                    if !trimmed.is_empty() {
                        return Some(strip_verbatim_prefix(Path::new(trimmed)));
                    }
                }
            }
        }
        None
    });
    let base_root = match custom_temp_root {
        Some(ref p)
            if req.mode == SandboxMode::WorkspaceWrite || !p.starts_with(&workspace_path) =>
        {
            p.clone()
        }
        _ => strip_verbatim_prefix(&std::env::temp_dir()),
    };
    let temp_base = base_root.join("zenshi-sbx");
    fs::create_dir_all(&temp_base)
        .map_err(|e| format!("Failed creating sandbox temp root: {e}"))?;
    let private_temp = temp_base.join(format!("s-{}-{:x}", std::process::id(), nonce));
    fs::create_dir_all(&private_temp)
        .map_err(|e| format!("Failed creating private sandbox temp dir: {e}"))?;

    let world_sid = create_well_known_sid_bytes(WinWorldSid)?;
    let low_label_sid = create_well_known_sid_bytes(WinLowLabelSid)?;
    let workspace_sid = derive_capability_sid("workspace", &workspace_path, false)?;
    let temp_sid = derive_capability_sid("temp", &private_temp, true)?;

    // Open current process token briefly to extract Logon Session SID
    let logon_sid_opt = unsafe {
        let ph = OpenProcess(PROCESS_QUERY_INFORMATION, FALSE, GetCurrentProcessId());
        if ph.is_null() {
            None
        } else {
            let _pg = OwnedHandle(ph);
            let mut tk: HANDLE = null_mut();
            if OpenProcessToken(ph, TOKEN_QUERY, &mut tk) == TRUE {
                let _tg = OwnedHandle(tk);
                extract_logon_sid(tk)?
            } else {
                None
            }
        }
    };

    // Apply capability ACL + Low Mandatory Label SACL grants before spawning
    if req.mode == SandboxMode::WorkspaceWrite {
        apply_directory_capability_grant(&workspace_path, &workspace_sid, &low_label_sid)?;
        apply_directory_capability_grant(&private_temp, &temp_sid, &low_label_sid)?;
    }

    struct TempCleanupGuard {
        dir: PathBuf,
        sid: Vec<u8>,
        granted: bool,
    }
    impl Drop for TempCleanupGuard {
        fn drop(&mut self) {
            if self.granted {
                revoke_temp_grant(&self.dir, &self.sid);
            }
            let _ = fs::remove_dir_all(&self.dir);
        }
    }
    let _temp_cleanup = TempCleanupGuard {
        dir: private_temp.clone(),
        sid: temp_sid.clone(),
        granted: req.mode == SandboxMode::WorkspaceWrite,
    };

    let mut restricting_sids: Vec<Vec<u8>> = Vec::new();
    if let Some(lsid) = logon_sid_opt {
        restricting_sids.push(lsid);
    }
    restricting_sids.push(world_sid.clone());
    if req.mode == SandboxMode::WorkspaceWrite {
        restricting_sids.push(workspace_sid.clone());
        restricting_sids.push(temp_sid.clone());
    }

    let default_dacl_sid = if req.mode == SandboxMode::WorkspaceWrite {
        &temp_sid
    } else {
        &world_sid
    };

    let restricted_token =
        build_restricted_sandbox_token(&restricting_sids, &low_label_sid, default_dacl_sid)?;

    // Build command line (either explicit executable + args, or PowerShell/cmd shell wrapper)
    let cmd_line_str = if let Some(ref explicit_args) = req.args {
        let mut parts = vec![quote_win_arg(&req.command)];
        for a in explicit_args {
            parts.push(quote_win_arg(a));
        }
        parts.join(" ")
    } else {
        let ps_exe = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";
        let wrapped = format!(
            "[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $OutputEncoding=[System.Text.UTF8Encoding]::new($false); $ProgressPreference='SilentlyContinue'; {cmd}; if ($LASTEXITCODE) {{ exit $LASTEXITCODE }}",
            cmd = req.command
        );
        format!(
            "{} -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command {}",
            quote_win_arg(ps_exe),
            quote_win_arg(&wrapped)
        )
    };

    let mut cmd_wide = to_wide_null(&cmd_line_str);
    let cwd_wide = to_wide_null(&work_dir.to_string_lossy());
    let env_block = build_unicode_env_block(&private_temp, req.env_overrides.as_ref());

    unsafe {
        // Create anonymous stdout/stderr pipes; mark read ends non-inheritable!
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: null_mut(),
            bInheritHandle: TRUE,
        };

        let (mut out_read, mut out_write): (HANDLE, HANDLE) = (null_mut(), null_mut());
        if CreatePipe(&mut out_read, &mut out_write, &sa, 65_536) == FALSE {
            return Err(format!("CreatePipe(stdout) failed: {}", GetLastError()));
        }
        let _ = SetHandleInformation(out_read, HANDLE_FLAG_INHERIT, 0);
        let out_write_guard = OwnedHandle(out_write);

        let (mut err_read, mut err_write): (HANDLE, HANDLE) = (null_mut(), null_mut());
        if CreatePipe(&mut err_read, &mut err_write, &sa, 65_536) == FALSE {
            CloseHandle(out_read);
            return Err(format!("CreatePipe(stderr) failed: {}", GetLastError()));
        }
        let _ = SetHandleInformation(err_read, HANDLE_FLAG_INHERIT, 0);
        let err_write_guard = OwnedHandle(err_write);

        let (mut in_read, mut in_write): (HANDLE, HANDLE) = (null_mut(), null_mut());
        if CreatePipe(&mut in_read, &mut in_write, &sa, 4096) == FALSE {
            CloseHandle(out_read);
            CloseHandle(err_read);
            return Err(format!("CreatePipe(stdin) failed: {}", GetLastError()));
        }
        // Close write end immediately so child receives EOF if it reads stdin
        CloseHandle(in_write);
        let in_read_guard = OwnedHandle(in_read);

        // Create Win32 Job Object with KILL_ON_JOB_CLOSE + active process fork-bomb cap
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            CloseHandle(out_read);
            CloseHandle(err_read);
            return Err(format!("CreateJobObjectW failed: {}", GetLastError()));
        }
        let job_guard = OwnedHandle(job);

        let mut job_limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        job_limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        job_limits.BasicLimitInformation.ActiveProcessLimit = max_procs;
        if SetInformationJobObject(
            job_guard.0,
            JobObjectExtendedLimitInformation,
            &job_limits as *const _ as *const c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == FALSE
        {
            CloseHandle(out_read);
            CloseHandle(err_read);
            return Err(format!("SetInformationJobObject failed: {}", GetLastError()));
        }

        let mut si: STARTUPINFOW = std::mem::zeroed();
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdInput = in_read_guard.0;
        si.hStdOutput = out_write_guard.0;
        si.hStdError = err_write_guard.0;

        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();

        // IMPORTANT: Do NOT pass CREATE_NO_WINDOW or CREATE_NEW_CONSOLE under Low-IL WRITE_RESTRICTED token
        // (avoids ntdll/conhost 0xC0000142 initialization failure while sharing headless pipes).
        let created = CreateProcessAsUserW(
            restricted_token.0,
            null(),
            cmd_wide.as_mut_ptr(),
            null(),
            null(),
            TRUE,
            CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
            env_block.as_ptr() as *const c_void,
            cwd_wide.as_ptr(),
            &si,
            &mut pi,
        );

        // Close parent copies of inheritable child pipe ends immediately!
        drop(out_write_guard);
        drop(err_write_guard);
        drop(in_read_guard);

        if created == FALSE {
            CloseHandle(out_read);
            CloseHandle(err_read);
            return Err(format!("CreateProcessAsUserW failed: {}", GetLastError()));
        }

        let proc_guard = OwnedHandle(pi.hProcess);
        let thread_guard = OwnedHandle(pi.hThread);

        if AssignProcessToJobObject(job_guard.0, proc_guard.0) == FALSE {
            let err = GetLastError();
            let _ = TerminateJobObject(job_guard.0, 1);
            CloseHandle(out_read);
            CloseHandle(err_read);
            return Err(format!("AssignProcessToJobObject failed: {err}"));
        }

        // Start pipe drains BEFORE resuming/waiting to prevent 64 KB pipe buffer deadlock!
        let out_read_addr = out_read as usize;
        let err_read_addr = err_read as usize;
        let out_reader = thread::spawn(move || drain_pipe_raw(out_read_addr));
        let err_reader = thread::spawn(move || drain_pipe_raw(err_read_addr));

        ResumeThread(thread_guard.0);

        let wait_rc = WaitForSingleObject(proc_guard.0, timeout_ms as u32);
        let mut timed_out = false;
        let mut exit_code: u32 = 0;

        if wait_rc == WAIT_TIMEOUT {
            timed_out = true;
            let _ = TerminateJobObject(job_guard.0, 137);
            let _ = WaitForSingleObject(proc_guard.0, 2_000);
            exit_code = 137;
        } else if wait_rc == WAIT_OBJECT_0 {
            if GetExitCodeProcess(proc_guard.0, &mut exit_code) == FALSE || exit_code == STILL_ACTIVE as u32 {
                exit_code = 0;
            }
            // Terminate any lingering background grandchild handles inside the Job Object after primary process exits
            let _ = TerminateJobObject(job_guard.0, 0);
        } else {
            let _ = TerminateJobObject(job_guard.0, 1);
            exit_code = 1;
        }

        let stdout = out_reader.join().unwrap_or_default();
        let stderr = err_reader.join().unwrap_or_default();

        let enforcement_label = match req.mode {
            SandboxMode::ReadOnly => "win32-restricted-token-low-il+job-object(read-only)",
            SandboxMode::WorkspaceWrite => {
                "win32-restricted-token-low-il+capability-sid-acl+job-object(workspace-write)"
            }
        };

        Ok(SandboxExecResponse {
            exit_code: exit_code as i32,
            stdout,
            stderr,
            timed_out,
            duration_ms: started.elapsed().as_millis() as u64,
            enforcement: enforcement_label.to_string(),
        })
    }
}
