//! Open one component at a time, relative to a pinned directory. A path checked
//! with lstat followed by an absolute open can be redirected between those calls.
use std::fs::{File, OpenOptions};
use std::io::{self, Result};
use std::mem::{offset_of, size_of, size_of_val};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::ptr::{null, null_mut};
use std::slice;

use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
use windows_sys::Wdk::Storage::FileSystem::{
    FILE_CREATE, FILE_DELETE_ON_CLOSE, FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN,
    FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT, NtCreateFile,
};
use windows_sys::Win32::Foundation::{
    ERROR_NO_MORE_FILES, OBJ_CASE_INSENSITIVE, RtlNtStatusToDosError, UNICODE_STRING,
};
use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::System::IO::{DeviceIoControl, IO_STATUS_BLOCK};
use windows_sys::Win32::System::WindowsProgramming::DRIVE_FIXED;

pub(super) fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "Unsafe or unsupported workspace entry",
    )
}

pub(super) fn check(ok: bool) -> Result<()> {
    if ok { Ok(()) } else { Err(invalid()) }
}

pub(super) fn win32(ok: i32) -> Result<()> {
    if ok != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

// NtCreateFile accepts stream names, device names and other spellings that can
// alias a different entry when a normal Win32 consumer opens the result.
fn component(name: &str) -> Result<()> {
    check(
        !name.is_empty()
            && !name.ends_with(['.', ' '])
            && name.encode_utf16().count() <= 255
            && !name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
            && !name.chars().any(char::is_control),
    )?;
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    check(
        !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) && !matches!(
            stem.strip_prefix("COM")
                .or_else(|| stem.strip_prefix("LPT")),
            Some("0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
        ),
    )
}

pub(super) fn seed_name(name: &str) -> Result<()> {
    component(name)?;
    let lower = name.to_ascii_lowercase();
    check(lower != ".git" && !lower.starts_with("git~"))
}

pub(super) fn local(path: &str) -> Result<String> {
    let path = path.replace('/', "\\");
    let bytes = path.as_bytes();
    check(bytes.len() > 3 && bytes[0].is_ascii_alphabetic() && &bytes[1..3] == b":\\")?;
    let path = path.trim_end_matches('\\');
    check(path.len() > 3)?;
    for name in path[3..].split('\\') {
        seed_name(name)?;
    }
    Ok(path.to_owned())
}

pub(super) fn final_path(file: &File) -> Result<String> {
    let mut buf = vec![0u16; 32768];
    // SAFETY: the synchronous call writes at most the supplied UTF-16 capacity.
    let n = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            buf.as_mut_ptr(),
            buf.len() as u32,
            VOLUME_NAME_DOS,
        )
    } as usize;
    check(n > 0 && n < buf.len())?;
    let path = String::from_utf16(&buf[..n]).map_err(|_| invalid())?;
    Ok(path.strip_prefix(r"\\?\").ok_or_else(invalid)?.to_owned())
}

pub(super) struct Directory {
    pub file: File,
    pub path: String,
    // Keep ancestors open without delete sharing for the duration of the operation.
    parents: Vec<File>,
}

impl Directory {
    /// Compare pinned directory identities as well as paths so case variants,
    /// alternate drive letters and short names cannot hide a nested destination.
    pub fn contains(&self, candidate: &Self) -> Result<bool> {
        let source = identity(&self.file)?;
        for ancestor in candidate.parents.iter().chain([&candidate.file]) {
            if identity(ancestor)? == source {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn open(raw: &str) -> Result<Self> {
        let path = local(raw)?;
        let drive = &path[..3];
        let wide: Vec<_> = drive.encode_utf16().chain([0]).collect();
        // SAFETY: drive is a validated, nul-terminated drive root.
        check(unsafe { GetDriveTypeW(wide.as_ptr()) } == DRIVE_FIXED)?;
        let mut file = OpenOptions::new()
            .read(true)
            .access_mode(FILE_READ_ATTRIBUTES | FILE_TRAVERSE)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(drive)?;
        check(final_path(&file)?.eq_ignore_ascii_case(drive))?;
        let mut parents = vec![];
        for name in path[3..].split('\\') {
            let next = child(&file, name, Open::Directory)?;
            parents.push(file);
            file = next;
        }
        let path = local(&final_path(&file)?)?;
        Ok(Self {
            file,
            path,
            parents,
        })
    }
}

pub(super) fn identity(file: &File) -> Result<(u64, [u8; 16])> {
    let mut id = FILE_ID_INFO::default();
    // SAFETY: FileIdInfo takes a single fixed-size FILE_ID_INFO.
    win32(unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            (&raw mut id).cast(),
            size_of_val(&id) as u32,
        )
    })?;
    Ok((id.VolumeSerialNumber, id.FileId.Identifier))
}

pub(super) const HAZARDS: u32 = FILE_ATTRIBUTE_DEVICE
    | FILE_ATTRIBUTE_OFFLINE
    | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
    | FILE_ATTRIBUTE_RECALL_ON_OPEN;

#[derive(Clone, Copy, Debug)]
pub(super) enum Open {
    Directory,
    Read,
    Inspect,
    CreateDirectory,
    CreateJunction,
    CreateFile,
    Probe,
}

pub(super) fn child(parent: &File, name: &str, kind: Open) -> Result<File> {
    component(name)?;
    let read_dir = FILE_TRAVERSE | FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES;
    let shared = FILE_SHARE_READ | FILE_SHARE_WRITE;
    let rw = FILE_GENERIC_READ | FILE_GENERIC_WRITE;
    let (access, share, disposition, flags) = match kind {
        Open::Directory => (read_dir, shared, FILE_OPEN, FILE_DIRECTORY_FILE),
        Open::Read => (
            FILE_GENERIC_READ,
            FILE_SHARE_READ,
            FILE_OPEN,
            FILE_NON_DIRECTORY_FILE,
        ),
        Open::Inspect => (
            FILE_READ_ATTRIBUTES,
            shared | FILE_SHARE_DELETE,
            FILE_OPEN,
            0,
        ),
        Open::CreateDirectory => (read_dir, FILE_SHARE_READ, FILE_CREATE, FILE_DIRECTORY_FILE),
        Open::CreateJunction => (rw, 0, FILE_CREATE, FILE_DIRECTORY_FILE),
        Open::CreateFile => (rw | DELETE, 0, FILE_CREATE, FILE_NON_DIRECTORY_FILE),
        Open::Probe => (
            rw | DELETE,
            0,
            FILE_CREATE,
            FILE_NON_DIRECTORY_FILE | FILE_DELETE_ON_CLOSE,
        ),
    };
    let mut wide: Vec<_> = name.encode_utf16().collect();
    let bytes = (wide.len() * 2) as u16;
    let leaf = UNICODE_STRING {
        Length: bytes,
        MaximumLength: bytes,
        Buffer: wide.as_mut_ptr(),
    };
    let attrs = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle(),
        ObjectName: &leaf,
        Attributes: OBJ_CASE_INSENSITIVE,
        ..Default::default()
    };
    let mut handle = null_mut();
    // SAFETY: all buffers live through this synchronous call. FILE_CREATE is
    // exclusive. The single relative name has no separators or stream syntax.
    let status = unsafe {
        NtCreateFile(
            &mut handle,
            access | SYNCHRONIZE,
            &attrs,
            &mut IO_STATUS_BLOCK::default(),
            null(),
            FILE_ATTRIBUTE_NORMAL,
            share,
            disposition,
            flags | FILE_SYNCHRONOUS_IO_NONALERT | FILE_OPEN_REPARSE_POINT,
            null(),
            0,
        )
    };
    if status < 0 {
        // SAFETY: status is the NTSTATUS returned by NtCreateFile.
        let error = io::Error::from_raw_os_error(unsafe { RtlNtStatusToDosError(status) } as i32);
        return Err(io::Error::new(error.kind(), format!("{kind:?}: {error}")));
    }
    // SAFETY: successful creation transfers ownership of one new handle.
    let file = unsafe { File::from_raw_handle(handle) };
    if !matches!(kind, Open::Inspect) && disposition == FILE_OPEN {
        let attrs = file.metadata()?.file_attributes();
        check(attrs & (FILE_ATTRIBUTE_REPARSE_POINT | HAZARDS) == 0)?;
        if matches!(kind, Open::Read) {
            check(attrs & (FILE_ATTRIBUTE_ENCRYPTED | FILE_ATTRIBUTE_SPARSE_FILE) == 0)?;
        }
    }
    Ok(file)
}

/// Enumerate through the same directory handle used for child opens, in bounded pages.
pub(super) fn entries(dir: &File, mut visit: impl FnMut(&str, u32) -> Result<()>) -> Result<()> {
    let mut page = vec![0u64; 2048];
    let capacity = size_of_val(&page[..]);
    loop {
        // SAFETY: the page is 8-byte aligned and its full byte count is supplied.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                dir.as_raw_handle(),
                FileFullDirectoryInfo,
                page.as_mut_ptr().cast(),
                capacity as u32,
            )
        };
        if ok == 0 {
            let e = io::Error::last_os_error();
            return if e.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                Ok(())
            } else {
                Err(e)
            };
        }
        let mut pos = 0;
        loop {
            check(pos + size_of::<FILE_FULL_DIR_INFO>() <= capacity && pos % 8 == 0)?;
            // SAFETY: checked alignment/size above, and the variable-length name
            // is read from the backing page after checking its byte range.
            let ptr = unsafe { page.as_ptr().cast::<u8>().add(pos) };
            let entry = unsafe { &*ptr.cast::<FILE_FULL_DIR_INFO>() };
            let start = offset_of!(FILE_FULL_DIR_INFO, FileName);
            let len = entry.FileNameLength as usize;
            check(len % 2 == 0 && pos + start + len <= capacity)?;
            let wide = unsafe { slice::from_raw_parts(ptr.add(start).cast::<u16>(), len / 2) };
            let name = String::from_utf16(wide).map_err(|_| invalid())?;
            if name != "." && name != ".." {
                visit(&name, entry.FileAttributes)?;
            }
            if entry.NextEntryOffset == 0 {
                break;
            }
            pos += entry.NextEntryOffset as usize;
        }
    }
}

pub(super) fn control(file: &File, code: u32, input: &[u8], output: &mut [u8]) -> Result<usize> {
    let mut returned = 0;
    // SAFETY: both slices are valid through this synchronous request.
    win32(unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            code,
            input.as_ptr().cast(),
            input.len() as u32,
            output.as_mut_ptr().cast(),
            output.len() as u32,
            &mut returned,
            null_mut(),
        )
    })?;
    Ok(returned as usize)
}
