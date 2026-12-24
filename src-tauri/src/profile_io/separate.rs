// One export file per profile: naming the files, and writing them as a set.

use super::*;
use std::io::{ErrorKind, Write};

/// Longest profile-name part of a file name, in bytes. Leaves room for the
/// prefix, a " (n)" suffix and the extension under the usual 255-byte limit.
const MAX_NAME_BYTES: usize = 150;
const MAX_NAME_ATTEMPTS: usize = 10_000;

pub(crate) fn validate_export_dir(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Export folder is required.".to_string());
    }
    let dir = PathBuf::from(trimmed);
    if !dir.is_dir() {
        return Err(format!("Export folder does not exist: {}", dir.display()));
    }
    Ok(dir)
}

/// File name (without extension) for a profile, valid on every desktop OS.
///
/// Path separators and characters Windows rejects become `-`, so a profile name
/// can never point outside the chosen folder. The fixed prefix also keeps
/// reserved Windows names such as `CON` from being used on their own.
pub(crate) fn export_file_stem(profile_name: &str) -> String {
    let mut name = String::new();
    for c in profile_name.trim().chars() {
        let c = match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '-',
            c if c.is_control() => '-',
            c => c,
        };
        if name.len() + c.len_utf8() > MAX_NAME_BYTES {
            break;
        }
        name.push(c);
    }
    let name = name.trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    let name = if name.is_empty() { "unnamed" } else { name };
    format!("galeon-profile-{name}")
}

/// Write each `(profile name, json)` to its own new file in `dir`.
///
/// Never replaces a file: a name that is taken, on disk or by an earlier profile
/// in this export, gets " (2)", " (3)" and so on. Names are compared without
/// case so the set can be copied to macOS or Windows. If any file fails, the
/// ones already written are removed, so no half set is left behind.
///
/// Returns the file names in order.
pub(crate) fn write_separate_exports(
    dir: &Path,
    exports: &[(String, String)],
) -> Result<Vec<String>, String> {
    let mut used: HashSet<String> = HashSet::new();
    let mut written: Vec<String> = Vec::new();
    for (profile_name, json) in exports {
        if let Err(e) = write_one_export(dir, profile_name, json, &mut used, &mut written) {
            let outcome = undo_separate_exports(dir, written);
            return Err(format!(
                "Failed to write the export file for profile {profile_name:?}: {e}. {outcome}"
            ));
        }
    }
    Ok(written)
}

/// Remove the files this export created and say what is left.
pub(crate) fn undo_separate_exports(dir: &Path, written: Vec<String>) -> String {
    let left: Vec<String> = written
        .into_iter()
        .filter(|name| std::fs::remove_file(dir.join(name)).is_err())
        .collect();
    if left.is_empty() {
        "No files were kept.".to_string()
    } else {
        format!("These files could not be removed: {}.", left.join(", "))
    }
}

fn write_one_export(
    dir: &Path,
    profile_name: &str,
    json: &str,
    used: &mut HashSet<String>,
    written: &mut Vec<String>,
) -> std::io::Result<()> {
    let stem = export_file_stem(profile_name);
    for n in 1..=MAX_NAME_ATTEMPTS {
        let file_name = if n == 1 {
            format!("{stem}.json")
        } else {
            format!("{stem} ({n}).json")
        };
        if !used.insert(file_name.to_lowercase()) {
            continue;
        }
        match crate::store_io::create_new_private_file(&dir.join(&file_name)) {
            Ok(mut file) => {
                // Recorded before the write so a partly written file is cleaned up too.
                written.push(file_name);
                return file.write_all(json.as_bytes());
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(
        ErrorKind::AlreadyExists,
        "too many files with this name in the folder",
    ))
}
