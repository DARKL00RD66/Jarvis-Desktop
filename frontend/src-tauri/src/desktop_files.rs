//! Scoped local file operations for the shared Windows desktop session.
//! Operations are explicit, bounded, non-recursive, and never traverse network/device paths.

use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

const MAX_READ_BYTES: u64 = 1024 * 1024;
const MAX_LIST_ENTRIES: usize = 500;
const MAX_TEXT_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct DesktopFileEntry {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    pub size: u64,
}

fn validate_input_path(raw: &str) -> Result<PathBuf, String> {
    let value = raw.trim();
    if value.is_empty() || value.len() > 32_767 {
        return Err("Enter a valid local Windows path.".into());
    }
    if value.starts_with("\\\\")
        || value.starts_with("//")
        || value.starts_with("\\\\?\\")
        || value.starts_with("\\\\.\\")
    {
        return Err("Network, device and extended namespace paths are not allowed.".into());
    }
    let path = PathBuf::from(value);
    if !path.is_absolute() {
        return Err("Use an absolute local path.".into());
    }
    if path
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("Parent-directory traversal is not allowed.".into());
    }
    Ok(path)
}

fn reject_symlink_components(path: &Path) -> Result<(), String> {
    let mut current = PathBuf::new();
    for component in path.components() {
        if matches!(component, Component::Prefix(_)) {
            current.push(component.as_os_str());
            continue;
        }
        current.push(component.as_os_str());
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err("Paths containing symbolic links are not allowed.".into());
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(format!("Cannot inspect path component: {error}")),
        }
    }
    Ok(())
}

fn existing_path(raw: &str) -> Result<PathBuf, String> {
    let path = validate_input_path(raw)?;
    reject_symlink_components(&path)?;
    let canonical = fs::canonicalize(&path).map_err(|e| format!("Cannot resolve path: {e}"))?;
    if !canonical.is_absolute() {
        return Err("Only absolute local paths are supported.".into());
    }
    Ok(canonical)
}

fn reject_symlink_destination(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            Err("Symbolic-link destinations are not allowed.".into())
        }
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Cannot inspect destination: {error}")),
    }
}

fn target_path(raw: &str) -> Result<PathBuf, String> {
    let path = validate_input_path(raw)?;
    let name = path
        .file_name()
        .ok_or("A file or folder name is required.")?;
    if name.is_empty() || name == "." || name == ".." {
        return Err("Invalid destination name.".into());
    }
    let parent = path
        .parent()
        .ok_or("Destination parent folder is required.")?;
    reject_symlink_components(parent)?;
    let parent =
        fs::canonicalize(parent).map_err(|e| format!("Cannot resolve destination folder: {e}"))?;
    if !parent.is_dir() {
        return Err("Destination parent must be a folder.".into());
    }
    let destination = parent.join(name);
    reject_symlink_destination(&destination)?;
    Ok(destination)
}

fn require_confirmation(confirmed: bool, operation: &str) -> Result<(), String> {
    if confirmed {
        Ok(())
    } else {
        Err(format!("{operation} requires explicit user confirmation."))
    }
}

pub fn list_directory(
    raw: &str,
    action: &crate::desktop_control::ActionLease,
) -> Result<Vec<DesktopFileEntry>, String> {
    action.ensure_active()?;
    let directory = existing_path(raw)?;
    if !directory.is_dir() {
        return Err("The selected path is not a folder.".into());
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(&directory).map_err(|e| format!("Cannot list folder: {e}"))? {
        action.ensure_active()?;
        let entry = entry.map_err(|e| format!("Cannot read folder entry: {e}"))?;
        let kind = entry
            .file_type()
            .map_err(|e| format!("Cannot inspect folder entry: {e}"))?;
        if kind.is_symlink() {
            continue;
        }
        let metadata = entry
            .metadata()
            .map_err(|e| format!("Cannot inspect file metadata: {e}"))?;
        entries.push(DesktopFileEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: entry.path().to_string_lossy().into_owned(),
            is_directory: kind.is_dir(),
            size: if kind.is_file() { metadata.len() } else { 0 },
        });
        if entries.len() >= MAX_LIST_ENTRIES {
            break;
        }
    }
    entries.sort_by_key(|item| (!item.is_directory, item.name.to_lowercase()));
    action.ensure_active()?;
    Ok(entries)
}

pub fn read_text_file(
    raw: &str,
    action: &crate::desktop_control::ActionLease,
) -> Result<String, String> {
    action.ensure_active()?;
    let path = existing_path(raw)?;
    let metadata = fs::metadata(&path).map_err(|e| format!("Cannot inspect file: {e}"))?;
    if !metadata.is_file() {
        return Err("Only individual files can be read.".into());
    }
    if metadata.len() > MAX_READ_BYTES {
        return Err("Text file exceeds the 1 MiB read limit.".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    fs::File::open(path)
        .and_then(|mut file| file.read_to_end(&mut bytes))
        .map_err(|e| format!("Cannot read file: {e}"))?;
    action.ensure_active()?;
    String::from_utf8(bytes).map_err(|_| "The selected file is not valid UTF-8 text.".into())
}

pub fn create_directory(
    raw: &str,
    confirmed: bool,
    action: &crate::desktop_control::ActionLease,
) -> Result<String, String> {
    require_confirmation(confirmed, "Creating a folder")?;
    action.ensure_active()?;
    let path = target_path(raw)?;
    fs::create_dir(&path).map_err(|e| format!("Cannot create folder: {e}"))?;
    action.ensure_active()?;
    Ok(path.to_string_lossy().into_owned())
}

pub fn write_text_file(
    raw: &str,
    content: &str,
    overwrite: bool,
    confirmed: bool,
    action: &crate::desktop_control::ActionLease,
) -> Result<String, String> {
    if content.len() > MAX_TEXT_BYTES {
        return Err("Text content exceeds the 1 MiB write limit.".into());
    }
    action.ensure_active()?;
    let path = target_path(raw)?;
    let exists = path.exists();
    if exists && !overwrite {
        return Err(
            "The destination already exists. Enable overwrite and confirm to replace it.".into(),
        );
    }
    if exists {
        require_confirmation(confirmed, "Overwriting a file")?;
        if !path.is_file() {
            return Err("Only an existing file can be overwritten.".into());
        }
    } else {
        require_confirmation(confirmed, "Creating a file")?;
    }
    action.ensure_active()?;
    let mut options = OpenOptions::new();
    options.write(true);
    if exists {
        options.truncate(true);
    } else {
        options.create_new(true);
    }
    let mut file = options
        .open(&path)
        .map_err(|e| format!("Cannot write file: {e}"))?;
    file.write_all(content.as_bytes())
        .map_err(|e| format!("Cannot write file: {e}"))?;
    file.flush()
        .map_err(|e| format!("Cannot flush file: {e}"))?;
    action.ensure_active()?;
    Ok(path.to_string_lossy().into_owned())
}

pub fn copy_file(
    source: &str,
    destination: &str,
    confirmed: bool,
    action: &crate::desktop_control::ActionLease,
) -> Result<String, String> {
    require_confirmation(confirmed, "Copying a file")?;
    action.ensure_active()?;
    let source = existing_path(source)?;
    if !source.is_file() {
        return Err("Only individual files can be copied; folders are not recursive.".into());
    }
    let destination = target_path(destination)?;
    if destination.exists() {
        require_confirmation(confirmed, "Overwriting the destination")?;
        if !destination.is_file() {
            return Err("The destination exists and is not a file.".into());
        }
    }
    action.ensure_active()?;
    fs::copy(&source, &destination).map_err(|e| format!("Cannot copy file: {e}"))?;
    action.ensure_active()?;
    Ok(destination.to_string_lossy().into_owned())
}

pub fn move_file(
    source: &str,
    destination: &str,
    confirmed: bool,
    action: &crate::desktop_control::ActionLease,
) -> Result<String, String> {
    require_confirmation(confirmed, "Moving a file")?;
    action.ensure_active()?;
    let source = existing_path(source)?;
    if !source.is_file() {
        return Err("Only individual files can be moved; folders are not recursive.".into());
    }
    let destination = target_path(destination)?;
    if destination.exists() {
        return Err("Move does not replace existing files. Choose a new destination path.".into());
    }
    action.ensure_active()?;
    fs::rename(&source, &destination).map_err(|e| format!("Cannot move file: {e}"))?;
    action.ensure_active()?;
    Ok(destination.to_string_lossy().into_owned())
}

pub fn delete_file(
    raw: &str,
    confirmed: bool,
    action: &crate::desktop_control::ActionLease,
) -> Result<(), String> {
    require_confirmation(confirmed, "Deleting a file")?;
    action.ensure_active()?;
    let path = existing_path(raw)?;
    if !path.is_file() {
        return Err("Only an individual file can be deleted.".into());
    }
    fs::remove_file(path).map_err(|e| format!("Cannot delete file: {e}"))?;
    action.ensure_active()?;
    Ok(())
}

pub fn delete_empty_directory(
    raw: &str,
    confirmed: bool,
    action: &crate::desktop_control::ActionLease,
) -> Result<(), String> {
    require_confirmation(confirmed, "Deleting a folder")?;
    action.ensure_active()?;
    let path = existing_path(raw)?;
    if !path.is_dir() {
        return Err("The selected path is not a folder.".into());
    }
    fs::remove_dir(path).map_err(|e| format!("Cannot delete folder (it must be empty): {e}"))?;
    action.ensure_active()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_relative_and_parent_traversal_paths() {
        assert!(validate_input_path("notes.txt").is_err());
        assert!(validate_input_path("C:\\safe\\..\\secret.txt").is_err());
    }

    #[test]
    fn requires_explicit_confirmation() {
        assert!(require_confirmation(false, "Deleting a file").is_err());
        assert!(require_confirmation(true, "Deleting a file").is_ok());
    }

    #[test]
    fn rejects_network_and_device_paths() {
        assert!(validate_input_path("\\\\server\\share\\file.txt").is_err());
        assert!(validate_input_path("\\\\.\\PhysicalDrive0").is_err());
    }
}
