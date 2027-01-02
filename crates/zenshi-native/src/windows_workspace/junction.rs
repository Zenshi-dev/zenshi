use std::fs::File;
use std::io::Result;

use windows_sys::Win32::Storage::FileSystem::MAXIMUM_REPARSE_DATA_BUFFER_SIZE;
use windows_sys::Win32::System::Ioctl::{FSCTL_GET_REPARSE_POINT, FSCTL_SET_REPARSE_POINT};
use windows_sys::Win32::System::SystemServices::IO_REPARSE_TAG_MOUNT_POINT;

use super::handles::{Open, check, child, control, invalid, local};

const MAX: usize = MAXIMUM_REPARSE_DATA_BUFFER_SIZE as usize;

/// Read the kernel substitute name directly. Resolving a link first would
/// already traverse an untrusted redirect (possibly even a network share).
pub(super) fn relative(link: &File, source: &str) -> Result<String> {
    let mut data = vec![0u8; MAX];
    let n = control(link, FSCTL_GET_REPARSE_POINT, &[], &mut data)?;
    check((16..=MAX).contains(&n) && data[..4] == IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes())?;
    let word = |at| u16::from_le_bytes([data[at], data[at + 1]]) as usize;
    let start = 16 + word(8);
    let len = word(10);
    check(word(4) + 8 == n && start % 2 == 0 && len % 2 == 0 && start + len <= n)?;
    let wide: Vec<_> = data[start..start + len]
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    let nt = String::from_utf16(&wide).map_err(|_| invalid())?;
    let target = local(nt.strip_prefix(r"\??\").ok_or_else(invalid)?)?;
    check(
        target
            .get(..source.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(source)),
    )?;
    Ok(target[source.len()..]
        .strip_prefix('\\')
        .ok_or_else(invalid)?
        .to_owned())
}

/// Create the junction itself in the private tree. The substitute path must
/// refer to the eventual published tree, even when it does not exist yet.
pub(super) fn create(parent: &File, name: &str, target: &str) -> Result<()> {
    let target = local(target)?;
    let nt = format!(r"\??\{target}");
    let sub = nt.encode_utf16().count() * 2;
    let print = target.encode_utf16().count() * 2;
    let size = 16 + sub + 2 + print + 2;
    check(size <= MAX)?;
    let mut data = Vec::with_capacity(size);
    data.extend(IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
    // REPARSE_DATA_BUFFER mount point offsets and lengths are byte counts.
    for word in [size - 8, 0, 0, sub, sub + 2, print] {
        data.extend((word as u16).to_le_bytes());
    }
    for word in nt
        .encode_utf16()
        .chain([0])
        .chain(target.encode_utf16())
        .chain([0])
    {
        data.extend(word.to_le_bytes());
    }
    let link = child(parent, name, Open::CreateJunction)?;
    control(&link, FSCTL_SET_REPARSE_POINT, &data, &mut [])?;
    Ok(())
}
