use std::fs::File;
use std::io::{self, Read, Result, Seek, SeekFrom, Write};
use std::mem::{size_of, size_of_val};
use std::os::windows::fs::MetadataExt;
use std::os::windows::io::AsRawHandle;
use std::ptr::null_mut;
use std::time::{SystemTime, UNIX_EPOCH};

use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::System::IO::DeviceIoControl;
use windows_sys::Win32::System::Ioctl::{
    DUPLICATE_EXTENTS_DATA, FSCTL_DUPLICATE_EXTENTS_TO_FILE, FSCTL_SET_COMPRESSION,
};
use windows_sys::Win32::System::SystemServices::{
    FILE_FILE_COMPRESSION, FILE_SUPPORTS_BLOCK_REFCOUNTING,
};

use super::handles::{Directory, Open, check, child, control, invalid, win32};

#[derive(Clone, Copy)]
pub(super) enum Mode {
    Reflink(u64),
    Compact,
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Self::Reflink(_) => "reflink",
            Self::Compact => "compact",
        }
    }

    pub fn select(source: &Directory, parent: &Directory) -> Result<Self> {
        let mut fs = [0u16; 32];
        let mut flags = 0;
        // SAFETY: output pointers and UTF-16 capacity match the volume API.
        win32(unsafe {
            GetVolumeInformationByHandleW(
                parent.file.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                &mut flags,
                fs.as_mut_ptr(),
                fs.len() as u32,
            )
        })?;
        let fs = String::from_utf16_lossy(&fs);
        let fs = fs.trim_end_matches('\0');
        if fs.eq_ignore_ascii_case("NTFS") && flags & FILE_FILE_COMPRESSION != 0 {
            return Ok(Self::Compact);
        }
        let drive = &parent.path[..3];
        check(
            fs.eq_ignore_ascii_case("ReFS")
                && flags & FILE_SUPPORTS_BLOCK_REFCOUNTING != 0
                && source.path[..3].eq_ignore_ascii_case(drive),
        )?;
        let drive: Vec<_> = drive.encode_utf16().chain([0]).collect();
        let (mut sectors, mut bytes) = (0, 0);
        // SAFETY: drive is a nul-terminated local volume root.
        win32(unsafe {
            GetDiskFreeSpaceW(drive.as_ptr(), &mut sectors, &mut bytes, &mut 0, &mut 0)
        })?;
        let cluster = u64::from(sectors) * u64::from(bytes);
        check(cluster.is_power_of_two() && cluster <= 65536)?;
        Ok(Self::Reflink(cluster))
    }

    /// Exercise the actual control on exclusive, delete-on-close files. No file
    /// in the source checkout is used as probe scratch space.
    pub fn probe(self, parent: &Directory) -> Result<()> {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| invalid())?
            .as_nanos();
        let prefix = format!(".zenshi-probe-{}-{stamp}", std::process::id());
        let mut source = child(&parent.file, &prefix, Open::Probe)?;
        let mut dest = child(&parent.file, &format!("{prefix}-copy"), Open::Probe)?;
        let data = vec![0x65; 65537];
        source.write_all(&data)?;
        source.sync_all()?;
        source.rewind()?;
        self.transfer(&source, &dest)?;
        dest.sync_all()?;
        dest.rewind()?;
        let mut actual = vec![];
        dest.read_to_end(&mut actual)?;
        check(actual == data)?;
        dest.rewind()?;
        dest.write_all(&[0])?;
        source.rewind()?;
        let mut first = [0];
        source.read_exact(&mut first)?;
        check(first[0] == data[0])
    }

    pub fn copy(self, source: &File, parent: &File, name: &str) -> Result<()> {
        let dest = child(parent, name, Open::CreateFile)?;
        let result = self.transfer(source, &dest);
        if result.is_err() {
            // Only the file we just created, by its still-exclusive handle.
            let delete = FILE_DISPOSITION_INFO { DeleteFile: true };
            // SAFETY: FileDispositionInfo takes one FILE_DISPOSITION_INFO.
            unsafe {
                SetFileInformationByHandle(
                    dest.as_raw_handle(),
                    FileDispositionInfo,
                    (&raw const delete).cast(),
                    size_of_val(&delete) as u32,
                )
            };
        }
        result
    }

    fn transfer(self, mut source: &File, mut dest: &File) -> Result<()> {
        let metadata = source.metadata()?;
        let len = metadata.len();
        let mut offset = 0;
        match self {
            Self::Compact => {
                control(
                    dest,
                    FSCTL_SET_COMPRESSION,
                    &COMPRESSION_FORMAT_DEFAULT.to_ne_bytes(),
                    &mut [],
                )?;
                check(dest.metadata()?.file_attributes() & FILE_ATTRIBUTE_COMPRESSED != 0)?;
            }
            Self::Reflink(cluster) => {
                dest.set_len(len)?;
                while let Some(count) = extent(len - offset, cluster) {
                    let request = DUPLICATE_EXTENTS_DATA {
                        FileHandle: source.as_raw_handle(),
                        SourceFileOffset: offset as i64,
                        TargetFileOffset: offset as i64,
                        ByteCount: count as i64,
                    };
                    // SAFETY: both file handles stay open and the request has the SDK layout.
                    win32(unsafe {
                        DeviceIoControl(
                            dest.as_raw_handle(),
                            FSCTL_DUPLICATE_EXTENTS_TO_FILE,
                            (&raw const request).cast(),
                            size_of::<DUPLICATE_EXTENTS_DATA>() as u32,
                            null_mut(),
                            0,
                            &mut 0,
                            null_mut(),
                        )
                    })?;
                    offset += count;
                }
                source.seek(SeekFrom::Start(offset))?;
                dest.seek(SeekFrom::Start(offset))?;
            }
        }
        // Only the partial last cluster is streamed on ReFS. A failed ioctl
        // returns above, without switching to a whole-file copy.
        if offset < len {
            check(io::copy(&mut source.take(len - offset), &mut dest)? == len - offset)?;
        }
        dest.set_modified(metadata.modified()?)?;
        // NTFS can defer compression until cached writes reach disk. Flush
        // substantial copies before the first usage scan, without forcing a
        // disk barrier for every tiny package file.
        if matches!(self, Self::Compact) && len >= 64 * 1024 {
            dest.sync_data()?;
        }
        Ok(())
    }
}

// Extents must end on cluster boundaries and be strictly smaller than 4 GiB.
pub(super) fn extent(remaining: u64, cluster: u64) -> Option<u64> {
    let count = remaining.min(1 << 30) / cluster * cluster;
    (count > 0).then_some(count)
}
