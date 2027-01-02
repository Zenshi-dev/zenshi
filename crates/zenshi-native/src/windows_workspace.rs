//! Windows-only, one-shot operations for private workspace staging directories.
//! Never replace an entry or clean up a tree on behalf of the caller.
mod handles;
mod junction;
#[cfg(test)]
mod tests;
mod transfer;

use std::collections::HashSet;
use std::fs::File;
use std::io::{ErrorKind, Result};
use std::mem::size_of_val;
use std::os::windows::fs::MetadataExt;
use std::os::windows::io::AsRawHandle;
use std::path::Path;

use serde_json::{Value, json};
use windows_sys::Win32::Storage::FileSystem::*;

use handles::{Directory, HAZARDS, Open, check, child, entries, invalid, local, seed_name, win32};
use transfer::Mode;

pub fn run(args: &[String]) -> Result<Value> {
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["probe", source, parent] => {
            let source = Directory::open(source)?;
            let parent = Directory::open(parent)?;
            let mode = Mode::select(&source, &parent)?;
            mode.probe(&parent)?;
            Ok(json!(mode.name()))
        }
        ["file", requested, source, dest] => {
            let (from, name) = parent_and_name(source)?;
            let (to, target) = parent_and_name(dest)?;
            let mode = Mode::select(&from, &to)?;
            check(mode.name() == *requested)?;
            let source = child(&from.file, &name, Open::Read)?;
            mode.copy(&source, &to.file, &target)?;
            Ok(json!(true))
        }
        ["seed", requested, source, dest, published] => {
            seed(requested, source, dest, published)?;
            Ok(json!(true))
        }
        ["usage", root] => {
            let root = Directory::open(root)?;
            let mut usage = Usage::default();
            usage.walk(&root.file, 0)?;
            Ok(json!({"bytes": usage.bytes, "allocatedBytes": usage.allocated}))
        }
        _ => Err(invalid()),
    }
}

fn parent_and_name(path: &str) -> Result<(Directory, String)> {
    let path = local(path)?;
    let (parent, name) = path.rsplit_once('\\').ok_or_else(invalid)?;
    Ok((Directory::open(parent)?, name.to_owned()))
}

fn seed(requested: &str, source: &str, dest: &str, published: &str) -> Result<()> {
    let source = Directory::open(source)?;
    let (stage, name) = parent_and_name(dest)?;
    let (workspace, final_name) = parent_and_name(published)?;
    let mode = Mode::select(&source, &stage)?;
    check(mode.name() == requested && name == final_name)?;
    let parent = Path::new(&stage.path);
    let base = Path::new(&workspace.path);
    check(parent == base || parent.parent() == Some(base))?;
    check(!source.contains(&stage)?)?;
    match child(&workspace.file, &name, Open::Inspect) {
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        _ => return Err(invalid()),
    }
    let root = child(&stage.file, &name, Open::CreateDirectory)?;
    let mut tree = Tree {
        source: &source.path,
        mode,
        links: vec![],
    };
    tree.copy(&source.file, &root, "", 0)?;
    // Only create links after all real directories and files exist. Verify
    // targets against the private copy, never by following a source junction.
    for (parent, leaf, relative) in tree.links {
        let target = descend(&root, &relative)?;
        let actual = handles::final_path(&target)?;
        let expected = format!(r"{}\{}\{}", stage.path, name, relative);
        check(actual.eq_ignore_ascii_case(&expected))?;
        let link_parent = descend(&root, &parent)?;
        let destination = format!(r"{}\{}\{}", workspace.path, name, relative);
        junction::create(&link_parent, &leaf, &destination)?;
    }
    Ok(())
}

fn descend(root: &File, relative: &str) -> Result<File> {
    let mut dir = root.try_clone()?;
    for part in relative.split('\\').filter(|p| !p.is_empty()) {
        seed_name(part)?;
        dir = child(&dir, part, Open::Directory)?;
    }
    Ok(dir)
}

const MAX_DEPTH: usize = 128;

struct Tree<'a> {
    source: &'a str,
    mode: Mode,
    links: Vec<(String, String, String)>,
}

impl Tree<'_> {
    fn copy(&mut self, from: &File, to: &File, relative: &str, depth: usize) -> Result<()> {
        check(depth <= MAX_DEPTH)?;
        entries(from, |name, attrs| {
            seed_name(name)?;
            check(attrs & HAZARDS == 0)?;
            if attrs & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                check(attrs & FILE_ATTRIBUTE_DIRECTORY != 0)?;
                let link = child(from, name, Open::Inspect)?;
                let target = junction::relative(&link, self.source)?;
                self.links
                    .push((relative.to_owned(), name.to_owned(), target));
            } else if attrs & FILE_ATTRIBUTE_DIRECTORY != 0 {
                let next = child(from, name, Open::Directory)?;
                let dest = child(to, name, Open::CreateDirectory)?;
                let path = if relative.is_empty() {
                    name.to_owned()
                } else {
                    format!(r"{relative}\{name}")
                };
                self.copy(&next, &dest, &path, depth + 1)?;
            } else {
                let file = child(from, name, Open::Read)?;
                self.mode.copy(&file, to, name)?;
            }
            Ok(())
        })
    }
}

#[derive(Default)]
struct Usage {
    bytes: u64,
    allocated: u64,
    // Track identities only when a file has multiple directory entries.
    linked: HashSet<(u64, [u8; 16])>,
}

impl Usage {
    fn walk(&mut self, dir: &File, depth: usize) -> Result<()> {
        check(depth <= MAX_DEPTH)?;
        entries(dir, |name, attrs| {
            if attrs & (FILE_ATTRIBUTE_REPARSE_POINT | HAZARDS) != 0 {
                return Ok(());
            }
            if attrs & FILE_ATTRIBUTE_DIRECTORY != 0 {
                return self.walk(&child(dir, name, Open::Directory)?, depth + 1);
            }
            let file = child(dir, name, Open::Inspect)?;
            let attrs = file.metadata()?.file_attributes();
            if attrs & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY | HAZARDS) != 0 {
                return Ok(());
            }
            let mut info = FILE_STANDARD_INFO::default();
            // SAFETY: each query supplies the fixed-size SDK structure for its class.
            win32(unsafe {
                GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    FileStandardInfo,
                    (&raw mut info).cast(),
                    size_of_val(&info) as u32,
                )
            })?;
            self.bytes = self
                .bytes
                .checked_add(info.EndOfFile.try_into().map_err(|_| invalid())?)
                .ok_or_else(invalid)?;
            if info.NumberOfLinks > 1 && !self.linked.insert(handles::identity(&file)?) {
                return Ok(());
            }
            let allocated = if attrs & (FILE_ATTRIBUTE_COMPRESSED | FILE_ATTRIBUTE_SPARSE_FILE) != 0
            {
                let mut compression = FILE_COMPRESSION_INFO::default();
                win32(unsafe {
                    GetFileInformationByHandleEx(
                        file.as_raw_handle(),
                        FileCompressionInfo,
                        (&raw mut compression).cast(),
                        size_of_val(&compression) as u32,
                    )
                })?;
                compression.CompressedFileSize
            } else {
                info.AllocationSize
            };
            self.allocated = self
                .allocated
                .checked_add(allocated.try_into().map_err(|_| invalid())?)
                .ok_or_else(invalid)?;
            Ok(())
        })
    }
}
