use super::*;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "zenshi-native-workspace-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn path(&self, name: &str) -> String {
        self.0
            .join(name.replace('/', "\\"))
            .to_str()
            .unwrap()
            .to_string()
    }

    fn mode(&self) -> Option<String> {
        let root = self.path("");
        let dir = Directory::open(&root).unwrap();
        Mode::select(&dir, &dir).ok()?;
        let res = run(&["probe".into(), root.clone(), root]).unwrap();
        Some(res.as_str().unwrap().to_string())
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn extent_alignment_and_tail() {
    for cluster in [4096, 65536] {
        for size in [0, 1, cluster - 1, cluster, cluster * 7 + 13, (1 << 33) + 3] {
            let mut remaining = size;
            while let Some(count) = transfer::extent(remaining, cluster) {
                assert!(count > 0 && count < 1 << 32 && count <= remaining);
                assert_eq!(count % cluster, 0);
                remaining -= count;
            }
            assert_eq!(remaining, size % cluster);
        }
    }
}

#[test]
fn reject_ambiguous_names_and_paths() {
    for name in [
        "..", ".", "", ".GIT", "git~1", "x:", "foo.", "foo ", "a/b", r"a\b", "nul.txt", "com1",
        "aux", "a:b",
    ] {
        assert!(seed_name(name).is_err(), "{name}");
    }
    for path in [
        r".\work",
        r"\\server\share",
        r"\\?\device",
        r"\rooted",
        "relative",
    ] {
        assert!(local(path).is_err());
    }
}

#[test]
fn probe_and_seed_independent_files() {
    let fixture = Fixture::new();
    let Some(mode) = fixture.mode() else {
        return;
    };
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 0);
    let source = fixture.path("source");
    let target = fixture.path("worker");
    fs::create_dir(&source).unwrap();
    let data = vec![95; 4 * 1024 * 1024 + 19];
    fs::write(fixture.path("source/data"), &data).unwrap();
    fs::write(fixture.path("source/empty"), []).unwrap();
    seed(&mode, &source, &target, &target).unwrap();
    assert!(seed(&mode, &source, &target, &target).is_err());
    let usage = run(&["usage".into(), target]).unwrap();
    assert_eq!(usage["bytes"], data.len());
    if mode == "compact" {
        assert!(usage["allocatedBytes"].as_u64().unwrap() < data.len() as u64 / 2);
    }
    assert_eq!(fs::read(fixture.path("worker/data")).unwrap(), data);
    fs::write(fixture.path("worker/data"), b"changed").unwrap();
    assert_eq!(fs::read(fixture.path("source/data")).unwrap(), data);
    let nested = fixture.path("source/nested");
    assert!(seed(&mode, &source, &nested, &nested).is_err());
    assert!(!Path::new(&nested).exists());
    let alternate = fixture.path("SOURCE/nested");
    assert!(seed(&mode, &source, &alternate, &alternate).is_err());
    assert!(!Path::new(&nested).exists());
}

#[test]
fn junctions_are_rebased_only_to_real_staged_directories() {
    let fixture = Fixture::new();
    let Some(mode) = fixture.mode() else {
        return;
    };
    let source = fixture.path("source");
    let staged = fixture.path("stage/deps");
    let published = fixture.path("deps");
    fs::create_dir_all(fixture.path("source/.pnpm/pkg")).unwrap();
    fs::create_dir(fixture.path("stage")).unwrap();
    fs::write(fixture.path("source/.pnpm/pkg/data"), b"original").unwrap();
    let from = Directory::open(&source).unwrap();
    junction::create(&from.file, "pkg", &fixture.path("source/.pnpm/pkg")).unwrap();
    seed(&mode, &source, &staged, &published).unwrap();
    fs::rename(staged, published).unwrap();
    fs::write(fixture.path("deps/pkg/data"), b"changed").unwrap();
    assert_eq!(
        fs::read(fixture.path("deps/.pnpm/pkg/data")).unwrap(),
        b"changed"
    );
    assert_eq!(
        fs::read(fixture.path("source/pkg/data")).unwrap(),
        b"original"
    );
    assert_eq!(run(&["usage".into(), source.clone()]).unwrap()["bytes"], 8);
    assert!(Directory::open(&fixture.path("source/pkg")).is_err());
    junction::create(&from.file, "outside", &fixture.path("deps")).unwrap();
    let other = fixture.path("bad");
    assert!(seed(&mode, &source, &other, &other).is_err());
    assert_eq!(run(&["usage".into(), source]).unwrap()["bytes"], 8);
}
