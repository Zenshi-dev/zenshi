use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use globset::{GlobBuilder, GlobMatcher};
use grep_matcher::Matcher;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::WalkBuilder;
use regex::Regex;
use serde::{Deserialize, Serialize};

const MAX_LINE_CHARS: usize = 400;

fn normalize_slashes(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn clip_line(s: &str) -> String {
    let trimmed = s.trim_end_matches(&['\r', '\n'][..]);
    if trimmed.chars().count() <= MAX_LINE_CHARS {
        trimmed.to_string()
    } else {
        let head: String = trimmed.chars().take(MAX_LINE_CHARS).collect();
        format!("{head}...")
    }
}

fn compile_glob_matcher(raw_pattern: &str) -> Result<(GlobMatcher, bool), String> {
    let norm = raw_pattern.replace('\\', "/");
    let norm = norm.strip_prefix("./").unwrap_or(&norm);
    let basename_fallback = !norm.contains('/');
    let glob = GlobBuilder::new(norm)
        .literal_separator(false)
        .backslash_escape(false)
        .build()
        .map_err(|e| format!("Invalid glob pattern '{raw_pattern}': {e}"))?;
    Ok((glob.compile_matcher(), basename_fallback))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobRequest {
    pub cwd: String,
    pub pattern: String,
    pub path: Option<String>,
    pub max_results: Option<usize>,
    pub dot: Option<bool>,
    pub include_ignored: Option<bool>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GlobMatchItem {
    pub relative_path: String,
    pub absolute_path: String,
    pub bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobResponse {
    pub matches: Vec<GlobMatchItem>,
    pub truncated: bool,
    pub scanned_dirs: usize,
}

pub fn run_glob(req: &GlobRequest) -> Result<GlobResponse, String> {
    let root = PathBuf::from(&req.cwd);
    let scope = match &req.path {
        Some(sub) if !sub.trim().is_empty() => root.join(sub),
        _ => root.clone(),
    };
    if !scope.exists() {
        return Err(format!("Search root directory does not exist: {}", scope.display()));
    }

    let max_results = req.max_results.unwrap_or(200).max(1);
    let dot = req.dot.unwrap_or(false);
    let include_ignored = req.include_ignored.unwrap_or(false);
    let (matcher, basename_fallback) = compile_glob_matcher(&req.pattern)?;

    let mut builder = WalkBuilder::new(&scope);
    builder
        .hidden(!dot)
        .git_ignore(!include_ignored)
        .git_global(!include_ignored)
        .git_exclude(!include_ignored)
        .ignore(!include_ignored)
        .parents(!include_ignored)
        .follow_links(false)
        .sort_by_file_name(|a, b| a.cmp(b));

    let mut matches = Vec::new();
    let mut truncated = false;
    let mut scanned_dirs = 0usize;

    for entry_res in builder.build() {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name == ".git" || name == "node_modules" {
                continue;
            }
        }
        let ft = match entry.file_type() {
            Some(t) => t,
            None => continue,
        };
        if ft.is_dir() {
            scanned_dirs += 1;
            continue;
        }
        if !ft.is_file() {
            continue;
        }

        let rel = match path.strip_prefix(&scope) {
            Ok(r) => normalize_slashes(r),
            Err(_) => normalize_slashes(path),
        };
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        let is_hit = matcher.is_match(&rel) || (basename_fallback && matcher.is_match(&file_name));
        if is_hit {
            if matches.len() >= max_results {
                truncated = true;
                break;
            }
            let bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            matches.push(GlobMatchItem {
                relative_path: rel,
                absolute_path: path.to_string_lossy().to_string(),
                bytes,
            });
        }
    }

    Ok(GlobResponse {
        matches,
        truncated,
        scanned_dirs,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepRequest {
    pub cwd: String,
    pub pattern: String,
    pub path: Option<String>,
    pub include: Option<String>,
    pub fixed_strings: Option<bool>,
    pub case_insensitive: Option<bool>,
    pub context_lines: Option<usize>,
    pub max_matches: Option<usize>,
    pub max_matches_per_file: Option<usize>,
    pub max_file_bytes: Option<u64>,
    pub include_ignored: Option<bool>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GrepMatchItem {
    pub file: String,
    pub absolute_path: String,
    pub line: usize,
    pub column: usize,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepResponse {
    pub matches: Vec<GrepMatchItem>,
    pub truncated: bool,
    pub files_searched: usize,
    pub files_skipped_binary: usize,
}

fn is_probably_binary(path: &Path) -> bool {
    let mut f = match fs::File::open(path) {
        Ok(file) => file,
        Err(_) => return false,
    };
    let mut buf = [0u8; 4096];
    let n = match f.read(&mut buf) {
        Ok(read_bytes) => read_bytes,
        Err(_) => return false,
    };
    buf[..n].contains(&0)
}

pub fn run_grep(req: &GrepRequest) -> Result<GrepResponse, String> {
    if req.pattern.is_empty() {
        return Err("Grep pattern must be non-empty.".to_string());
    }
    let root = PathBuf::from(&req.cwd);
    let scope = match &req.path {
        Some(sub) if !sub.trim().is_empty() => root.join(sub),
        _ => root.clone(),
    };
    if !scope.exists() {
        return Err(format!("Grep target path does not exist: {}", scope.display()));
    }

    let fixed = req.fixed_strings.unwrap_or(false);
    let case_insensitive = req.case_insensitive.unwrap_or(false);
    let max_matches = req.max_matches.unwrap_or(100).max(1);
    let max_per_file = req.max_matches_per_file.unwrap_or(50).max(1);
    let max_file_bytes = req.max_file_bytes.unwrap_or(2 * 1024 * 1024).max(1024);
    let context_lines = req.context_lines.unwrap_or(0);
    let include_ignored = req.include_ignored.unwrap_or(false);

    let expr = if fixed {
        regex::escape(&req.pattern)
    } else {
        req.pattern.clone()
    };
    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(case_insensitive)
        .line_terminator(Some(b'\n'))
        .build(&expr)
        .map_err(|e| format!("Invalid grep regex '{}': {e}", req.pattern))?;

    let include_filter = match &req.include {
        Some(inc) if !inc.trim().is_empty() => Some(compile_glob_matcher(inc)?),
        _ => None,
    };

    let mut matches = Vec::new();
    let mut truncated = false;
    let mut files_searched = 0usize;
    let mut files_skipped_binary = 0usize;

    let search_file = |abs_path: &Path,
                       rel_file: String,
                       matches: &mut Vec<GrepMatchItem>,
                       truncated: &mut bool,
                       files_searched: &mut usize,
                       files_skipped_binary: &mut usize| {
        if matches.len() >= max_matches {
            *truncated = true;
            return;
        }
        if let Some((ref inc_glob, basename_also)) = include_filter {
            let fname = abs_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if !inc_glob.is_match(&rel_file) && !(basename_also && inc_glob.is_match(&fname)) {
                return;
            }
        }
        let meta = match fs::metadata(abs_path) {
            Ok(m) => m,
            Err(_) => return,
        };
        if !meta.is_file() || meta.len() > max_file_bytes {
            return;
        }
        if is_probably_binary(abs_path) {
            *files_skipped_binary += 1;
            return;
        }

        if context_lines == 0 {
            let mut searcher = SearcherBuilder::new()
                .binary_detection(BinaryDetection::quit(b'\x00'))
                .line_number(true)
                .build();
            let mut file_hits = 0usize;
            let mut searched_ok = false;
            let _ = searcher.search_path(
                &matcher,
                abs_path,
                UTF8(|lnum, line| {
                    searched_ok = true;
                    if matches.len() >= max_matches {
                        *truncated = true;
                        return Ok(false);
                    }
                    if file_hits >= max_per_file {
                        *truncated = true;
                        return Ok(false);
                    }
                    let col = matcher
                        .find(line.as_bytes())
                        .ok()
                        .flatten()
                        .map(|m| line[..m.start()].chars().count() + 1)
                        .unwrap_or(1);
                    file_hits += 1;
                    matches.push(GrepMatchItem {
                        file: rel_file.clone(),
                        absolute_path: abs_path.to_string_lossy().to_string(),
                        line: lnum as usize,
                        column: col,
                        text: clip_line(line),
                        before: None,
                        after: None,
                    });
                    Ok(true)
                }),
            );
            *files_searched += 1;
        } else {
            let content = match fs::read_to_string(abs_path) {
                Ok(c) => c,
                Err(_) => return,
            };
            *files_searched += 1;
            let lines: Vec<&str> = content.lines().collect();
            let mut file_hits = 0usize;
            for (idx, &line_str) in lines.iter().enumerate() {
                if matches.len() >= max_matches {
                    *truncated = true;
                    break;
                }
                if file_hits >= max_per_file {
                    *truncated = true;
                    break;
                }
                if let Ok(Some(m)) = matcher.find(line_str.as_bytes()) {
                    file_hits += 1;
                    let col = line_str[..m.start()].chars().count() + 1;
                    let b_start = idx.saturating_sub(context_lines);
                    let before_vec: Vec<String> =
                        lines[b_start..idx].iter().map(|s| clip_line(s)).collect();
                    let a_end = (idx + 1 + context_lines).min(lines.len());
                    let after_vec: Vec<String> =
                        lines[idx + 1..a_end].iter().map(|s| clip_line(s)).collect();
                    matches.push(GrepMatchItem {
                        file: rel_file.clone(),
                        absolute_path: abs_path.to_string_lossy().to_string(),
                        line: idx + 1,
                        column: col,
                        text: clip_line(line_str),
                        before: if before_vec.is_empty() { None } else { Some(before_vec) },
                        after: if after_vec.is_empty() { None } else { Some(after_vec) },
                    });
                }
            }
        }
    };

    if scope.is_file() {
        let rel = scope
            .strip_prefix(&root)
            .map(normalize_slashes)
            .unwrap_or_else(|_| {
                scope
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default()
            });
        search_file(
            &scope,
            rel,
            &mut matches,
            &mut truncated,
            &mut files_searched,
            &mut files_skipped_binary,
        );
        return Ok(GrepResponse {
            matches,
            truncated,
            files_searched,
            files_skipped_binary,
        });
    }

    let mut walker = WalkBuilder::new(&scope);
    walker
        .hidden(false)
        .git_ignore(!include_ignored)
        .git_global(!include_ignored)
        .git_exclude(!include_ignored)
        .ignore(!include_ignored)
        .parents(!include_ignored)
        .follow_links(false)
        .sort_by_file_name(|a, b| a.cmp(b));

    for entry_res in walker.build() {
        if matches.len() >= max_matches {
            truncated = true;
            break;
        }
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };
        let p = entry.path();
        if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
            if name == ".git" || name == "node_modules" {
                continue;
            }
        }
        let ft = match entry.file_type() {
            Some(t) => t,
            None => continue,
        };
        if !ft.is_file() {
            continue;
        }
        let rel = p
            .strip_prefix(&root)
            .or_else(|_| p.strip_prefix(&scope))
            .map(normalize_slashes)
            .unwrap_or_else(|_| normalize_slashes(p));
        search_file(
            p,
            rel,
            &mut matches,
            &mut truncated,
            &mut files_searched,
            &mut files_skipped_binary,
        );
    }

    Ok(GrepResponse {
        matches,
        truncated,
        files_searched,
        files_skipped_binary,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolsRequest {
    pub cwd: String,
    pub path: Option<String>,
    pub query: Option<String>,
    pub max_symbols: Option<usize>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SymbolItem {
    pub file: String,
    pub line: usize,
    pub kind: String,
    pub name: String,
    pub signature: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolsResponse {
    pub symbols: Vec<SymbolItem>,
    pub files_scanned: usize,
    pub truncated: bool,
}

fn symbol_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?x)
            ^\s*(?:export\s+(?:default\s+)?)?(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?
            (?P<kind>function|class|interface|type|enum|struct|trait|impl|fn|def|func)\s+
            (?P<name>[A-Za-z_][A-Za-z0-9_]*)",
        )
        .expect("valid symbol regex")
    })
}

pub fn run_symbols(req: &SymbolsRequest) -> Result<SymbolsResponse, String> {
    let root = PathBuf::from(&req.cwd);
    let scope = match &req.path {
        Some(sub) if !sub.trim().is_empty() => root.join(sub),
        _ => root.clone(),
    };
    if !scope.exists() {
        return Err(format!("Symbols target path does not exist: {}", scope.display()));
    }

    let max_symbols = req.max_symbols.unwrap_or(250).max(1);
    let query_lower = req.query.as_ref().map(|q| q.trim().to_lowercase()).filter(|q| !q.is_empty());
    let re = symbol_regex();

    let mut symbols = Vec::new();
    let mut files_scanned = 0usize;
    let mut truncated = false;

    let code_exts = [
        "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "rs", "go", "py", "java", "kt", "swift",
    ];

    let scan_file = |p: &Path,
                     rel: String,
                     symbols: &mut Vec<SymbolItem>,
                     files_scanned: &mut usize,
                     truncated: &mut bool| {
        if symbols.len() >= max_symbols {
            *truncated = true;
            return;
        }
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
        if !code_exts.contains(&ext) {
            return;
        }
        let meta = match fs::metadata(p) {
            Ok(m) => m,
            Err(_) => return,
        };
        if !meta.is_file() || meta.len() > 1024 * 1024 {
            return;
        }
        let content = match fs::read_to_string(p) {
            Ok(c) => c,
            Err(_) => return,
        };
        *files_scanned += 1;
        for (idx, line) in content.lines().enumerate() {
            if symbols.len() >= max_symbols {
                *truncated = true;
                break;
            }
            if let Some(caps) = re.captures(line) {
                let kind = caps.name("kind").map(|m| m.as_str()).unwrap_or("symbol");
                let name = caps.name("name").map(|m| m.as_str()).unwrap_or("");
                if let Some(ref q) = query_lower {
                    if !name.to_lowercase().contains(q) {
                        continue;
                    }
                }
                symbols.push(SymbolItem {
                    file: rel.clone(),
                    line: idx + 1,
                    kind: kind.to_string(),
                    name: name.to_string(),
                    signature: clip_line(line.trim()),
                });
            }
        }
    };

    if scope.is_file() {
        let rel = scope
            .strip_prefix(&root)
            .map(normalize_slashes)
            .unwrap_or_else(|_| normalize_slashes(&scope));
        scan_file(&scope, rel, &mut symbols, &mut files_scanned, &mut truncated);
    } else {
        let mut walker = WalkBuilder::new(&scope);
        walker
            .hidden(false)
            .git_ignore(true)
            .follow_links(false)
            .sort_by_file_name(|a, b| a.cmp(b));
        for entry_res in walker.build() {
            if symbols.len() >= max_symbols {
                truncated = true;
                break;
            }
            let entry = match entry_res {
                Ok(e) => e,
                Err(_) => continue,
            };
            let p = entry.path();
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if name == ".git" || name == "node_modules" || name == "dist" || name == "out" || name == "target" {
                    continue;
                }
            }
            if entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                let rel = p
                    .strip_prefix(&root)
                    .map(normalize_slashes)
                    .unwrap_or_else(|_| normalize_slashes(p));
                scan_file(p, rel, &mut symbols, &mut files_scanned, &mut truncated);
            }
        }
    }

    Ok(SymbolsResponse {
        symbols,
        files_scanned,
        truncated,
    })
}
