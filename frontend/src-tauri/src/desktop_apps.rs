//! Narrow Windows application launching without a shell or caller-supplied arguments.
use crate::desktop_control::ActionLease;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;

const MAX_IDENTIFIER_CHARS: usize = 1024;

fn normalize_executable_name(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 260 {
        return Err("Enter an application name or an absolute .exe path.".into());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains("..")
    {
        return Err("For an application name, use only letters, numbers, dots, hyphens, or underscores. Arguments and shell commands are not accepted.".into());
    }
    Ok(if trimmed.to_ascii_lowercase().ends_with(".exe") {
        trimmed.to_string()
    } else {
        format!("{trimmed}.exe")
    })
}

fn is_executable_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
}

fn resolve_executable(identifier: &str) -> Result<PathBuf, String> {
    let value = identifier.trim();
    if value.is_empty() || value.chars().count() > MAX_IDENTIFIER_CHARS {
        return Err("Application identifier is empty or too long.".into());
    }
    let supplied_path = Path::new(value);
    if supplied_path.is_absolute() {
        if value.starts_with(r"\\") {
            return Err("Network executable paths are not allowed.".into());
        }
        let canonical = supplied_path
            .canonicalize()
            .map_err(|_| "The specified application path does not exist.".to_string())?;
        if !is_executable_file(&canonical) {
            return Err("The selected path must point to an existing .exe file.".into());
        }
        return Ok(canonical);
    }

    let name = normalize_executable_name(value)?;
    let path_value = std::env::var_os("PATH")
        .ok_or_else(|| "Windows PATH is unavailable; use an absolute .exe path.".to_string())?;
    for directory in std::env::split_paths(&path_value) {
        if !directory.is_absolute() {
            continue;
        }
        if let Ok(canonical) = directory.join(&name).canonicalize() {
            if is_executable_file(&canonical) {
                return Ok(canonical);
            }
        }
    }
    Err(format!(
        "Could not find {name} in the Windows PATH. Use the full path to its .exe file."
    ))
}

/// Launch one validated executable in the current interactive user session.
/// No shell, command-line arguments, elevation, or file/protocol handlers are used.
pub fn launch_application(
    identifier: &str,
    confirmed: bool,
    action: &ActionLease,
) -> Result<String, String> {
    if !confirmed {
        return Err("Launching an application requires explicit user confirmation.".into());
    }
    action.ensure_active()?;
    let executable = resolve_executable(identifier)?;
    action.ensure_active()?;
    let child = Command::new(&executable)
        .spawn()
        .map_err(|error| format!("Windows could not launch the application: {error}"))?;
    let name = executable
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or("application");
    Ok(format!("Started {name} (process ID {}).", child.id()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_simple_application_names_and_adds_exe() {
        assert_eq!(
            normalize_executable_name("notepad").unwrap(),
            "notepad.exe"
        );
        assert_eq!(
            normalize_executable_name("Code-Insiders.exe").unwrap(),
            "Code-Insiders.exe"
        );
    }

    #[test]
    fn rejects_arguments_shell_syntax_and_relative_paths() {
        assert!(normalize_executable_name("notepad.exe --help").is_err());
        assert!(normalize_executable_name("cmd.exe /c whoami").is_err());
        assert!(normalize_executable_name("app;calc").is_err());
        assert!(normalize_executable_name("../app").is_err());
    }

    #[test]
    fn rejects_empty_or_oversized_identifiers() {
        assert!(resolve_executable("  ").is_err());
        assert!(resolve_executable(&"a".repeat(MAX_IDENTIFIER_CHARS + 1)).is_err());
    }
}
