use serde::Serialize;
use std::{path::Path, process::Command};

#[derive(Serialize)]
pub struct BrowserOption {
    name: String,
    path: String,
}

#[tauri::command]
pub fn list_browsers() -> Vec<BrowserOption> {
    let mut browsers = Vec::new();
    #[cfg(target_os = "windows")]
    for (name, relative) in [
        ("Microsoft Edge", r"Microsoft\Edge\Application\msedge.exe"),
        ("Google Chrome", r"Google\Chrome\Application\chrome.exe"),
        ("Firefox", r"Mozilla Firefox\firefox.exe"),
        (
            "Brave",
            r"BraveSoftware\Brave-Browser\Application\brave.exe",
        ),
    ] {
        for root in ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"] {
            if let Some(root) = std::env::var_os(root) {
                let path = Path::new(&root).join(relative);
                if path.is_file() {
                    browsers.push(BrowserOption {
                        name: name.into(),
                        path: path.to_string_lossy().into_owned(),
                    });
                    break;
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    for (name, path) in [
        ("Safari", "/Applications/Safari.app"),
        ("Google Chrome", "/Applications/Google Chrome.app"),
        ("Microsoft Edge", "/Applications/Microsoft Edge.app"),
        ("Firefox", "/Applications/Firefox.app"),
    ] {
        if Path::new(path).is_dir() {
            browsers.push(BrowserOption {
                name: name.into(),
                path: path.into(),
            });
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    for (name, executable) in [
        ("Google Chrome", "google-chrome"),
        ("Chromium", "chromium"),
        ("Firefox", "firefox"),
        ("Microsoft Edge", "microsoft-edge"),
        ("Brave", "brave-browser"),
    ] {
        if let Some(path) = std::env::var_os("PATH").and_then(|paths| {
            std::env::split_paths(&paths)
                .map(|dir| dir.join(executable))
                .find(|path| path.is_file())
        }) {
            browsers.push(BrowserOption {
                name: name.into(),
                path: path.to_string_lossy().into_owned(),
            });
        }
    }
    browsers
}

#[tauri::command]
pub async fn choose_browser() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        #[cfg(target_os = "windows")]
        let mut command = {
            use std::os::windows::process::CommandExt;
            let mut command = Command::new("powershell.exe");
            command.creation_flags(0x08000000).args(["-NoProfile", "-STA", "-Command", "Add-Type -AssemblyName System.Windows.Forms; $dialog = New-Object System.Windows.Forms.OpenFileDialog; $dialog.Filter = 'Applications (*.exe)|*.exe'; if ($dialog.ShowDialog() -eq 'OK') { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::Write($dialog.FileName) }"]);
            command
        };
        #[cfg(target_os = "macos")]
        let mut command = { let mut command = Command::new("osascript"); command.args(["-e", "POSIX path of (choose application)"]); command };
        #[cfg(all(unix, not(target_os = "macos")))]
        let mut command = { let mut command = Command::new("zenity"); command.arg("--file-selection"); command };
        let output = command.output().map_err(|error| format!("无法打开浏览器选择窗口：{error}"))?;
        if !output.status.success() { return Ok(None); }
        let path = String::from_utf8(output.stdout).map_err(|_| "浏览器路径编码无效")?;
        let path = path.trim();
        Ok((!path.is_empty()).then(|| path.to_owned()))
    }).await.map_err(|_| "浏览器选择任务中断".to_string())?
}

pub fn open(url: &str, label: &str, browser: Option<&str>) -> Result<(), String> {
    let Some(browser) = browser.filter(|value| !value.is_empty()) else {
        return crate::open_external_url(url, label);
    };
    let path = Path::new(browser);
    if !path.is_absolute() || !path.exists() {
        return Err("所选浏览器不存在，请在设置中重新选择".into());
    }
    #[cfg(target_os = "macos")]
    let mut command = if path.is_dir() {
        let mut command = Command::new("open");
        command.arg("-a").arg(path);
        command
    } else {
        Command::new(path)
    };
    #[cfg(not(target_os = "macos"))]
    let mut command = Command::new(path);
    command
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("无法使用所选浏览器打开{label}：{error}"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn rejects_relative_or_missing_browser() {
        assert!(super::open("https://example.com", "网页", Some("missing-browser")).is_err());
    }
}
