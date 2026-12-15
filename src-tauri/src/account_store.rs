//! 本机账户库。凭据仅在后端读取和落盘，IPC 只返回展示所需的摘要。
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use toml_edit::{value, DocumentMut};

const STORE_VERSION: u32 = 1;
pub(crate) const STORE_NAME: &str = "config.json";
const DATA_DIRECTORY: &str = ".codex-desk";
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LABEL_CHARS: usize = 48;

#[derive(Default)]
pub struct AccountStoreState(pub tokio::sync::Mutex<()>);

/// 额度查询与续期使用的凭据快照，只在后端进程内流转，禁止序列化。
pub(crate) struct QuotaTarget {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) email: Option<String>,
    pub(crate) account_id: String,
    pub(crate) auth: Value,
    pub(crate) saved_auth: Option<Value>,
    pub(crate) selected: bool,
}

#[derive(Clone)]
pub struct AccountStore {
    home: PathBuf,
    path: PathBuf,
}

#[derive(Serialize, Deserialize)]
struct SavedAccount {
    id: String,
    label: String,
    identity: Identity,
    // 禁止为含凭据的类型派生 Debug，防止错误诊断意外输出令牌。
    auth: Value,
    updated_at: u64,
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct Identity {
    // 凭据声明的 ChatGPT 账户标识，用于确认目标凭据归属。
    account_id: String,
    // JWT 用户主体；同一账户/工作区标识下的不同用户不能合并保存。
    subject: Option<String>,
    email: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct StoreFile {
    version: u32,
    accounts: Vec<SavedAccount>,
    #[serde(default)]
    settings: std::collections::HashMap<String, String>,
}

impl Default for StoreFile {
    fn default() -> Self {
        Self {
            version: STORE_VERSION,
            accounts: Vec::new(),
            settings: Default::default(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSummary {
    id: String,
    label: String,
    email: Option<String>,
    updated_at: u64,
    // 表示当前 auth.json 与此账户匹配，不推断外部客户端的内存登录状态。
    selected: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStoreSnapshot {
    accounts: Vec<AccountSummary>,
    storage_mode: String,
    can_save_current: bool,
    current_email: Option<String>,
    // 仅报告当前已保存账户的令牌是否变化，凭据内容不进入 IPC。
    current_credentials_changed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchOutcome {
    // 原服务已运行且成功重启；原本未运行时保持关闭。
    pub restarted: bool,
    // 凭据已提交后的服务重启错误；与凭据写入失败分开报告，避免误导用户重试。
    pub restart_error: Option<String>,
    // 凭据已经提交后，摘要读取失败不能被报告成“切换失败”。
    pub snapshot: Option<AccountStoreSnapshot>,
}

impl AccountStore {
    pub fn from_app(_app: &tauri::AppHandle) -> Result<Self, String> {
        let home = codex_home()?;
        Ok(Self {
            home,
            path: data_directory()?.join(STORE_NAME),
        })
    }

    pub fn read_settings(&self) -> Result<std::collections::HashMap<String, String>, String> {
        Ok(self.load()?.settings)
    }

    pub fn save_setting(&self, key: String, value: String) -> Result<(), String> {
        let mut store = self.load()?;
        store.settings.insert(key, value);
        self.persist(&store)
    }

    pub fn snapshot(&self) -> Result<AccountStoreSnapshot, String> {
        let mode = self.storage_mode()?;
        let current_auth = if mode == "file" {
            self.read_current()
                .ok()
                .and_then(|auth| normalized_auth(&auth).ok())
        } else {
            None
        };
        let current = current_auth.as_ref().and_then(|auth| identity(auth).ok());
        let store = self.load()?;
        // 只比较令牌，忽略 last_refresh 等元数据，避免时间变化误报凭据更新。
        let current_credentials_changed = store.accounts.iter().any(|account| {
            current
                .as_ref()
                .is_some_and(|id| same_identity(id, &account.identity))
                && current_auth.as_ref().is_some_and(|auth| {
                    if credentials_older(auth, &account.auth) {
                        return false;
                    }
                    ["id_token", "access_token", "refresh_token"]
                        .iter()
                        .any(|field| {
                            auth.get("tokens").and_then(|tokens| tokens.get(*field))
                                != account
                                    .auth
                                    .get("tokens")
                                    .and_then(|tokens| tokens.get(*field))
                        })
                })
        });
        let mut accounts = store
            .accounts
            .into_iter()
            .map(|a| AccountSummary {
                selected: current
                    .as_ref()
                    .is_some_and(|id| same_identity(id, &a.identity)),
                id: a.id,
                label: a.label,
                email: a.identity.email,
                updated_at: a.updated_at,
            })
            .collect::<Vec<_>>();
        accounts.sort_by(|a, b| {
            b.selected
                .cmp(&a.selected)
                .then_with(|| a.label.cmp(&b.label))
        });
        Ok(AccountStoreSnapshot {
            accounts,
            storage_mode: mode,
            can_save_current: current.is_some(),
            current_email: current.and_then(|id| id.email),
            current_credentials_changed,
        })
    }

    pub fn save_current(&self, label: &str) -> Result<AccountStoreSnapshot, String> {
        self.ensure_file_mode()?;
        let label = checked_label(label)?;
        self.save_login(&self.read_current()?, &label)?;
        self.snapshot()
    }

    /// 独立登录只收录凭据，不自动覆盖当前 auth.json。
    pub fn save_login(&self, auth: &Value, label: &str) -> Result<(), String> {
        let auth = normalized_auth(auth)?;
        let id = identity(&auth)?;
        // 授权前无法获知新账户邮箱；在拿到凭据后命名，避免借用当前账户邮箱。
        let label = if label.trim().is_empty() {
            let prefix = id
                .email
                .as_deref()
                .and_then(|email| email.split_once('@'))
                .map(|(prefix, _)| prefix.trim())
                .filter(|prefix| !prefix.is_empty() && !prefix.chars().any(char::is_control));
            // 邮箱前缀可能超过账户名称长度上限；缺少邮箱时仍保存授权结果，之后可重命名。
            prefix
                .unwrap_or("ChatGPT 账户")
                .chars()
                .take(MAX_LABEL_CHARS)
                .collect()
        } else {
            checked_label(label)?
        };
        let mut store = self.load()?;
        if let Some(account) = store
            .accounts
            .iter_mut()
            .find(|a| same_identity(&a.identity, &id))
        {
            if credentials_older(&auth, &account.auth) {
                return Err("该凭据早于已保存的登录，已保留较新的凭据，请重新连接账户".into());
            }
            account.label = label;
            account.identity = id;
            account.auth = auth;
            account.updated_at = now();
        } else {
            let mut key = format!("{:x}-{}", now(), store.accounts.len());
            while store.accounts.iter().any(|a| a.id == key) {
                key.push('x');
            }
            store.accounts.push(SavedAccount {
                id: key,
                label,
                identity: id,
                auth,
                updated_at: now(),
            });
        }
        self.persist(&store)
    }

    pub fn rename(&self, id: &str, label: &str) -> Result<AccountStoreSnapshot, String> {
        let label = checked_label(label)?;
        let mut store = self.load()?;
        let account = store
            .accounts
            .iter_mut()
            .find(|a| a.id == id)
            .ok_or("账户已被移除，请刷新列表")?;
        account.label = label;
        account.updated_at = now();
        self.persist(&store)?;
        self.snapshot()
    }

    pub fn remove(&self, id: &str) -> Result<AccountStoreSnapshot, String> {
        let mut store = self.load()?;
        let index = store
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or("账户已被移除，请刷新列表")?;
        store.accounts.remove(index);
        // 删除的是 Desk 的保存记录，不注销当前 Codex 登录。
        self.persist(&store)?;
        self.snapshot()
    }

    pub fn validate_target(&self, id: &str) -> Result<(), String> {
        self.ensure_file_mode()?;
        let store = self.load()?;
        let target = store
            .accounts
            .iter()
            .find(|a| a.id == id)
            .ok_or("账户已被移除，请刷新列表")?;
        let actual = identity(&target.auth)?;
        if !same_identity(&actual, &target.identity) {
            return Err("保存的账户信息不一致，请重新保存该账户".into());
        }
        Ok(())
    }

    pub fn activate(&self, id: &str) -> Result<(), String> {
        self.validate_target(id)?;
        let mut store = self.load()?;
        // 重新读取退出/刷新后的最新凭据，保留 Codex 轮换的 refresh_token。
        // 当前登录读失败时停止切换，避免误用或丢失无法识别的认证数据。
        let current_path = self.home.join("auth.json");
        if current_path
            .try_exists()
            .map_err(|_| "无法检查当前登录信息")?
        {
            let auth = self.read_current()?;
            if let Ok(current_id) = identity(&auth) {
                if let Some(current) = store
                    .accounts
                    .iter_mut()
                    .find(|a| same_identity(&a.identity, &current_id))
                {
                    // 独立登录不会改写 auth.json，切走时不能用旧会话覆盖新登录。
                    if !credentials_older(&auth, &current.auth) {
                        current.auth = normalized_auth(&auth)?;
                        current.updated_at = now();
                    }
                }
            } else {
                return Err("当前登录不是可切换的 ChatGPT 账户，请先检查登录方式".into());
            }
        }
        let target = store
            .accounts
            .iter()
            .find(|a| a.id == id)
            .ok_or("账户已被移除，请刷新列表")?;
        let auth = normalized_auth(&target.auth)?;
        // 先持久保存旧账户，再替换 live auth；后续没有影响切换结果的必要写入。
        self.persist(&store)?;
        write_json(&current_path, &auth)
    }

    pub fn enable_file_mode(&self) -> Result<AccountStoreSnapshot, String> {
        let mut config = self.read_config()?;
        config["cli_auth_credentials_store"] = value("file");
        atomic_write(
            &self.home.join("config.toml"),
            config.to_string().as_bytes(),
        )?;
        self.snapshot()
    }

    /// 同一账户优先查询较新的凭据，未保存的当前登录也可查询。
    pub fn quota_targets(&self) -> Result<Vec<QuotaTarget>, String> {
        let current_auth = if self.storage_mode().ok().as_deref() == Some("file") {
            self.read_current()
                .ok()
                .and_then(|auth| normalized_auth(&auth).ok())
        } else {
            None
        };
        let current = current_auth.as_ref().and_then(|auth| identity(auth).ok());
        let store = self.load()?;
        let mut targets = store
            .accounts
            .into_iter()
            .map(|account| {
                let selected = current
                    .as_ref()
                    .is_some_and(|id| same_identity(id, &account.identity));
                let saved_auth = normalized_auth(&account.auth)?;
                Ok(QuotaTarget {
                    selected,
                    id: account.id,
                    label: account.label,
                    email: account.identity.email,
                    account_id: account.identity.account_id,
                    auth: current_auth.as_ref()
                        .filter(|live| selected && !credentials_older(live, &saved_auth))
                        .unwrap_or(&saved_auth)
                        .clone(),
                    saved_auth: Some(saved_auth),
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        if let (Some(auth), Some(id)) = (current_auth, current) {
            if !targets.iter().any(|target| target.selected) {
                let label = id
                    .email
                    .as_deref()
                    .and_then(|email| email.split('@').next())
                    .unwrap_or("ChatGPT 账户")
                    .chars()
                    .take(MAX_LABEL_CHARS)
                    .collect();
                targets.push(QuotaTarget {
                    id: format!(
                        "current:{}:{}",
                        id.account_id,
                        id.subject.as_deref().unwrap_or_default()
                    ),
                    label,
                    email: id.email,
                    account_id: id.account_id,
                    auth,
                    saved_auth: None,
                    selected: true,
                });
            }
        }
        Ok(targets)
    }

    /// 只替换查询开始时仍未变化的凭据；外部登录、切换或删除后不能覆盖新状态。
    pub(crate) fn persist_refreshed_auth(
        &self,
        target: &QuotaTarget,
        refreshed: &Value,
    ) -> Result<(), String> {
        let refreshed = normalized_auth(refreshed)?;
        validate_same_identity(&target.auth, &refreshed)?;
        // 查询期间账户可能已切换；凭据仍匹配时同步续期结果，避免丢失轮换令牌。
        if let Ok(current) = self.read_current().and_then(|auth| normalized_auth(&auth)) {
            if current == target.auth {
                write_json(&self.home.join("auth.json"), &refreshed)?;
            }
        }
        let mut store = self.load()?;
        if let Some(account) = store
            .accounts
            .iter_mut()
            .find(|account| account.id == target.id)
        {
            if target
                .saved_auth
                .as_ref()
                .is_some_and(|old| normalized_auth(&account.auth).as_ref() == Ok(old))
            {
                account.auth = refreshed;
                account.updated_at = now();
                self.persist(&store)?;
            }
        }
        Ok(())
    }

    fn ensure_file_mode(&self) -> Result<(), String> {
        if self.storage_mode()? != "file" {
            return Err("当前登录存储方式不支持账户切换，请先启用文件管理".into());
        }
        Ok(())
    }

    fn storage_mode(&self) -> Result<String, String> {
        let config = self.read_config()?;
        Ok(match config.get("cli_auth_credentials_store") {
            None => "file".into(),
            Some(item) => match item.as_str() {
                Some("file") => "file",
                Some("auto") => "auto",
                Some("keyring") => "keyring",
                _ => "unsupported",
            }
            .into(),
        })
    }

    fn read_config(&self) -> Result<DocumentMut, String> {
        let path = self.home.join("config.toml");
        let text = match read_bytes(&path) {
            Ok(bytes) => String::from_utf8(bytes).map_err(|_| "Codex 配置编码无效")?,
            Err(_) if !path.try_exists().unwrap_or(true) => String::new(),
            Err(_) => return Err("无法读取 Codex 配置，请检查文件权限".into()),
        };
        // TOML 解析器的原始错误可能附带含密钥的配置片段，不能透传。
        text.parse::<DocumentMut>()
            .map_err(|_| "Codex 配置格式无效，请先修正配置".into())
    }

    fn read_current(&self) -> Result<Value, String> {
        read_json(&self.home.join("auth.json"))
            .map_err(|_| "无法读取当前登录信息，请在账户管理中登录并切换账户，使用文件存储".into())
    }

    fn load(&self) -> Result<StoreFile, String> {
        if !self.path.try_exists().map_err(|_| "无法检查账户库")? {
            return Ok(StoreFile::default());
        }
        let store: StoreFile = read_json(&self.path)
            .map_err(|_| "账户库无法读取，请检查权限或恢复备份；原文件未被覆盖")?;
        if store.version != STORE_VERSION {
            return Err("账户库版本不受支持，原文件未被覆盖".into());
        }
        Ok(store)
    }
    fn persist(&self, store: &StoreFile) -> Result<(), String> {
        write_json(&self.path, store)
    }
}

fn codex_home() -> Result<PathBuf, String> {
    let home = std::env::var_os("CODEX_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            let variable = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
            std::env::var_os(variable)
                .filter(|value| !value.is_empty())
                .map(|value| PathBuf::from(value).join(".codex"))
        })
        .ok_or("无法定位本机 Codex 目录")?;
    if !home.is_absolute() {
        return Err("CODEX_HOME 必须是绝对路径".into());
    }
    Ok(home)
}

/// Desk 自有数据统一存放在 Codex 目录同级，不读取旧应用数据目录。
pub fn data_directory() -> Result<PathBuf, String> {
    Ok(codex_home()?
        .parent()
        .ok_or("无法定位 Codex 目录的上级目录")?
        .join(DATA_DIRECTORY))
}

fn same_identity(a: &Identity, b: &Identity) -> bool {
    a.account_id == b.account_id && a.subject == b.subject
}

fn claim(token: Option<&str>) -> Option<Value> {
    let payload = token?.split('.').nth(1)?;
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()
}

// 只在同一身份内比较。文件修改、重命名和重新保存都不代表令牌重新签发。
fn credentials_older(candidate: &Value, saved: &Value) -> bool {
    fn issued(auth: &Value) -> Option<i64> {
        claim(auth.pointer("/tokens/access_token")?.as_str())?.get("iat")?.as_i64()
    }
    fn refreshed(auth: &Value) -> Option<time::OffsetDateTime> {
        time::OffsetDateTime::parse(
            auth.get("last_refresh")?.as_str()?,
            &time::format_description::well_known::Rfc3339,
        ).ok()
    }
    if let Some((a, b)) = issued(candidate).zip(issued(saved)) {
        if a != b {
            return a < b;
        }
    }
    // 同秒签发或缺少 iat 时比较刷新时间，无法判断时保留原有轮换行为。
    refreshed(candidate).zip(refreshed(saved)).is_some_and(|(a, b)| a < b)
}

fn nonempty(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .filter(|v| !v.trim().is_empty())
}

fn identity(auth: &Value) -> Result<Identity, String> {
    if auth.get("auth_mode").and_then(Value::as_str) != Some("chatgpt") {
        return Err("仅支持保存 ChatGPT 登录账户，API Key 不会进入账户库".into());
    }
    let tokens = auth.get("tokens").ok_or("登录信息不完整，请重新登录")?;
    if nonempty(tokens.get("access_token")).is_none()
        || nonempty(tokens.get("refresh_token")).is_none()
    {
        return Err("登录信息不完整，请重新登录".into());
    }
    let id_claims = claim(nonempty(tokens.get("id_token")));
    let access_claims = claim(nonempty(tokens.get("access_token")));
    let declared = nonempty(tokens.get("account_id"));
    let claim_ids: Vec<&str> = [&id_claims, &access_claims]
        .into_iter()
        .filter_map(|claims| {
            claims.as_ref().and_then(|c| {
                nonempty(
                    c.get("https://api.openai.com/auth")
                        .and_then(|v| v.get("chatgpt_account_id")),
                )
            })
        })
        .collect();
    let account_id = declared
        .or_else(|| claim_ids.first().copied())
        .ok_or("无法识别账户身份，请重新登录")?;
    if claim_ids.iter().any(|id| *id != account_id) {
        return Err("登录信息中的账户身份不一致".into());
    }
    let subjects: Vec<&str> = [&id_claims, &access_claims]
        .into_iter()
        .filter_map(|claims| claims.as_ref().and_then(|value| nonempty(value.get("sub"))))
        .collect();
    if subjects
        .iter()
        .any(|subject| Some(subject) != subjects.first())
    {
        return Err("登录信息中的用户身份不一致".into());
    }
    let field = |key: &str| {
        [&id_claims, &access_claims].into_iter().find_map(|c| {
            c.as_ref()
                .and_then(|v| nonempty(v.get(key)))
                .map(str::to_owned)
        })
    };
    // JWT 解码只用于展示与记录归属，不视为服务端认证或令牌有效性校验。
    Ok(Identity {
        account_id: account_id.into(),
        subject: field("sub"),
        email: field("email"),
    })
}

pub(crate) fn normalized_auth(auth: &Value) -> Result<Value, String> {
    let id = identity(auth)?;
    let mut tokens = serde_json::Map::new();
    for field in ["id_token", "access_token", "refresh_token"] {
        if let Some(token) = nonempty(auth.get("tokens").and_then(|v| v.get(field))) {
            tokens.insert(field.into(), token.into());
        }
    }
    tokens.insert("account_id".into(), id.account_id.into());
    let mut result =
        serde_json::json!({ "auth_mode": "chatgpt", "OPENAI_API_KEY": null, "tokens": tokens });
    if let Some(refresh) = nonempty(auth.get("last_refresh")) {
        result["last_refresh"] = refresh.into();
    }
    Ok(result)
}

pub(crate) fn validate_same_identity(original: &Value, next: &Value) -> Result<(), String> {
    if same_identity(&identity(original)?, &identity(next)?) {
        Ok(())
    } else {
        Err("刷新凭据所属账户不一致，请重新登录".into())
    }
}

pub(crate) fn checked_label(label: &str) -> Result<String, String> {
    let label = label.trim();
    if label.is_empty()
        || label.chars().count() > MAX_LABEL_CHARS
        || label.chars().any(char::is_control)
    {
        return Err("账户名称需为 1–48 个字符，且不能包含控制字符".into());
    }
    Ok(label.into())
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn read_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "文件无法读取")?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > MAX_FILE_BYTES {
        return Err("文件类型或大小不受支持".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| "文件无法读取")?
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "文件无法读取")?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("文件过大".into());
    }
    Ok(bytes)
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, String> {
    serde_json::from_slice(&read_bytes(path)?).map_err(|_| "文件格式无效".into())
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|_| "无法编码本机账户信息")?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("账户库过大，请移除不再使用的账户".into());
    }
    atomic_write(path, &bytes)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("无法定位保存目录")?;
    fs::create_dir_all(parent).map_err(|_| "无法创建保存目录")?;
    if path.try_exists().map_err(|_| "无法检查保存文件")?
        && fs::symlink_metadata(path)
            .map_err(|_| "无法检查保存文件")?
            .file_type()
            .is_symlink()
    {
        return Err("无法写入链接文件".into());
    }
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|_| "无法创建临时保存文件")?;
    file.write_all(bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|_| "保存失败，原文件未被替换")?;
    file.persist(path)
        .map_err(|_| "无法替换登录信息，请检查文件权限")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn settings_and_accounts_survive_each_others_writes() {
        let (_dir, store) = setup();
        store.save_login(&auth("a", "refresh-a"), "账户").unwrap();
        store.save_setting("codex-desk-theme".into(), "dark".into()).unwrap();
        store.save_login(&auth("b", "refresh-b"), "第二个账户").unwrap();
        let saved = store.load().unwrap();
        assert_eq!(saved.accounts.len(), 2);
        assert_eq!(saved.settings.get("codex-desk-theme").map(String::as_str), Some("dark"));
        fs::write(&store.path, b"broken").unwrap();
        assert!(store.save_setting("codex-desk-theme".into(), "light".into()).is_err());
        assert_eq!(fs::read(&store.path).unwrap(), b"broken");
    }

    fn setup() -> (tempfile::TempDir, AccountStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = AccountStore {
            home: dir.path().join("codex"),
            path: dir.path().join("desk").join(STORE_NAME),
        };
        (dir, store)
    }
    fn auth(id: &str, refresh: &str) -> Value {
        json!({"auth_mode":"chatgpt","tokens":{"account_id":id,"access_token":"test-access","refresh_token":refresh}})
    }

    #[cfg(windows)]
    #[test]
    fn switch_restarts_daemon_and_reports_partial_failure() {
        tauri::async_runtime::block_on(async {
            for (restart_status, fail) in [("restarted", ""), ("invalid", ""), ("restarted", "restart")] {
                let (dir, store) = setup();
                write_json(&store.home.join("auth.json"), &auth("a", "refresh-a")).unwrap();
                let target = store.save_current("目标账户").unwrap().accounts[0]
                    .id
                    .clone();
                write_json(&store.home.join("auth.json"), &auth("b", "refresh-b")).unwrap();
                let executable = dir.path().join("fake cli.cmd");
                // 只使用临时目录中的假 CLI，重启时必须读到已提交的目标凭据。
                fs::write(&executable, format!(
                    "@echo off\r\nfindstr /C:\"refresh-a\" \"%~dp0codex\\auth.json\" >nul\r\nif errorlevel 1 exit /b 9\r\necho %*>>\"%~dp0daemon.log\"\r\nif \"%3\"==\"{fail}\" exit /b 1\r\necho {{\"status\":\"{restart_status}\"}}\r\nexit /b 0\r\n"
                )).unwrap();
                let outcome =
                    crate::app_server::apply_auth_change(store.clone(), target, Some(&executable))
                        .await
                        .unwrap();
                assert_eq!(store.read_current().unwrap()["tokens"]["account_id"], "a");
                assert!(outcome
                    .snapshot
                    .unwrap()
                    .accounts
                    .iter()
                    .any(|account| account.selected));
                assert_eq!(outcome.restarted, restart_status == "restarted" && fail.is_empty());
                if fail.is_empty() && restart_status == "restarted" {
                    assert!(outcome.restart_error.is_none());
                } else {
                    assert!(outcome.restart_error.is_some());
                }
                let log = fs::read_to_string(dir.path().join("daemon.log")).unwrap();
                assert_eq!(log.lines().map(str::trim).collect::<Vec<_>>(), vec!["app-server daemon restart"]);

                fs::remove_file(dir.path().join("daemon.log")).unwrap();
                assert!(crate::app_server::apply_auth_change(
                    store.clone(),
                    "missing".into(),
                    Some(&executable)
                )
                .await
                .is_err());
                assert!(!dir.path().join("daemon.log").exists());
            }
        });
    }

    #[test]
    fn current_account_uses_live_credentials_even_without_a_saved_record() {
        let (_dir, store) = setup();
        write_json(&store.home.join("auth.json"), &auth("a", "original")).unwrap();
        let targets = store.quota_targets().unwrap();
        assert_eq!(targets.len(), 1);
        assert!(targets[0].selected && targets[0].saved_auth.is_none());
        store.save_current("个人").unwrap();
        write_json(
            &store.home.join("auth.json"),
            &auth("a", "external-rotation"),
        )
        .unwrap();
        let targets = store.quota_targets().unwrap();
        assert_eq!(targets.len(), 1);
        assert_eq!(
            targets[0].auth["tokens"]["refresh_token"],
            "external-rotation"
        );
        assert_eq!(
            targets[0].saved_auth.as_ref().unwrap()["tokens"]["refresh_token"],
            "original"
        );
    }

    #[test]
    fn independent_login_survives_stale_live_file_and_switching() {
        let (_dir, store) = setup();
        let live = store.home.join("auth.json");
        let mut old = auth("a", "old");
        let mut new = normalized_auth(&auth("a", "new")).unwrap();
        for (value, issued) in [(&mut old, 100), (&mut new, 200)] {
            let payload = URL_SAFE_NO_PAD.encode(json!({"iat":issued}).to_string());
            value["tokens"]["access_token"] = format!("test.{payload}.test").into();
        }
        write_json(&live, &old).unwrap();
        store.save_login(&new, "个人").unwrap();
        let a = store.snapshot().unwrap().accounts[0].id.clone();
        assert!(!store.snapshot().unwrap().current_credentials_changed);
        assert!(store.save_current("旧副本").is_err());
        assert_eq!(store.quota_targets().unwrap()[0].auth, new);
        assert_eq!(store.read_current().unwrap(), old);
        store.save_login(&auth("b", "other"), "工作").unwrap();
        let b = store.load().unwrap().accounts[1].id.clone();
        store.activate(&b).unwrap();
        store.activate(&a).unwrap();
        assert_eq!(store.read_current().unwrap(), new);
    }

    #[test]
    fn refresh_time_fallback_compares_instants_and_accepts_newer_rotation() {
        let mut old = auth("a", "old");
        let mut new = auth("a", "new");
        old["last_refresh"] = "2026-12-15T08:00:00+08:00".into();
        new["last_refresh"] = "2026-12-15T00:01:00Z".into();
        assert!(credentials_older(&old, &new));
        assert!(!credentials_older(&new, &old));
    }

    #[test]
    fn renewed_credentials_update_current_and_saved_copies() {
        let (_dir, store) = setup();
        write_json(&store.home.join("auth.json"), &auth("a", "original")).unwrap();
        store.save_current("个人").unwrap();
        let target = store.quota_targets().unwrap().remove(0);
        store
            .persist_refreshed_auth(&target, &auth("a", "rotated"))
            .unwrap();
        assert_eq!(
            store.read_current().unwrap()["tokens"]["refresh_token"],
            "rotated"
        );
        assert_eq!(
            store.load().unwrap().accounts[0].auth["tokens"]["refresh_token"],
            "rotated"
        );
        assert!(store
            .persist_refreshed_auth(&target, &auth("b", "wrong-account"))
            .is_err());
    }

    #[test]
    fn renewal_updates_account_activated_during_query() {
        let (_dir, store) = setup();
        write_json(&store.home.join("auth.json"), &auth("a", "original")).unwrap();
        store.save_current("个人").unwrap();
        write_json(&store.home.join("auth.json"), &auth("b", "other")).unwrap();
        let target = store.quota_targets().unwrap().into_iter().find(|target| target.account_id == "a").unwrap();
        assert!(!target.selected);
        store.activate(&target.id).unwrap();
        store.persist_refreshed_auth(&target, &auth("a", "rotated")).unwrap();
        assert_eq!(store.read_current().unwrap()["tokens"]["refresh_token"], "rotated");
    }

    #[test]
    fn renewal_never_overwrites_external_switch_updates_or_deleted_accounts() {
        let (_dir, store) = setup();
        write_json(&store.home.join("auth.json"), &auth("a", "original")).unwrap();
        store.save_current("个人").unwrap();
        let target = store.quota_targets().unwrap().remove(0);
        store
            .save_login(&auth("a", "new-login"), "重新登录")
            .unwrap();
        write_json(&store.home.join("auth.json"), &auth("b", "external-switch")).unwrap();
        store
            .persist_refreshed_auth(&target, &auth("a", "rotated"))
            .unwrap();
        assert_eq!(store.read_current().unwrap()["tokens"]["account_id"], "b");
        assert_eq!(
            store.load().unwrap().accounts[0].auth["tokens"]["refresh_token"],
            "new-login"
        );
        store.remove(&target.id).unwrap();
        store
            .persist_refreshed_auth(&target, &auth("a", "rotated"))
            .unwrap();
        assert!(store.load().unwrap().accounts.is_empty());
    }

    #[test]
    fn keyring_mode_can_query_saved_accounts_without_claiming_current_identity() {
        let (_dir, store) = setup();
        store.save_login(&auth("a", "original"), "个人").unwrap();
        atomic_write(
            &store.home.join("config.toml"),
            b"cli_auth_credentials_store = 'keyring'\n",
        )
        .unwrap();
        write_json(&store.home.join("auth.json"), &auth("a", "stale-file")).unwrap();
        let targets = store.quota_targets().unwrap();
        assert_eq!(targets.len(), 1);
        assert!(!targets[0].selected);
        assert_eq!(targets[0].auth["tokens"]["refresh_token"], "original");
    }

    #[test]
    fn login_name_defaults_to_authorized_email_prefix_and_allows_custom_names() {
        let (_dir, store) = setup();
        let mut login = auth("new", "refresh");
        let payload = URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&json!({"email":"peter@example.com"})).unwrap());
        login["tokens"]["id_token"] = format!("test.{payload}.test").into();
        store.save_login(&login, "   ").unwrap();
        assert_eq!(store.snapshot().unwrap().accounts[0].label, "peter");
        store.save_login(&login, " 工作账户 ").unwrap();
        assert_eq!(store.snapshot().unwrap().accounts[0].label, "工作账户");
        assert!(store.save_login(&login, "bad\nname").is_err());
        store.save_login(&auth("no-email", "refresh"), "").unwrap();
        assert!(store
            .snapshot()
            .unwrap()
            .accounts
            .iter()
            .any(|a| a.label == "ChatGPT 账户"));
        assert!(store.save_current("").is_err());
    }

    #[test]
    fn automatic_login_name_respects_the_character_limit() {
        let (_dir, store) = setup();
        let mut login = auth("new", "refresh");
        let payload = URL_SAFE_NO_PAD.encode(
            serde_json::to_vec(&json!({"email":format!("{}@example.com", "名".repeat(60))}))
                .unwrap(),
        );
        login["tokens"]["id_token"] = format!("test.{payload}.test").into();
        store.save_login(&login, "").unwrap();
        assert_eq!(
            store.snapshot().unwrap().accounts[0].label.chars().count(),
            MAX_LABEL_CHARS
        );
    }

    #[test]
    fn independent_login_saves_without_replacing_current_credentials() {
        let (_dir, store) = setup();
        write_json(&store.home.join("auth.json"), &auth("current", "original")).unwrap();
        store
            .save_login(&auth("new", "new-refresh"), "新账户")
            .unwrap();
        assert_eq!(
            store.read_current().unwrap()["tokens"]["account_id"],
            "current"
        );
        assert_eq!(store.snapshot().unwrap().accounts.len(), 1);
        store
            .save_login(&auth("new", "rotated"), "更新账户")
            .unwrap();
        assert_eq!(store.snapshot().unwrap().accounts.len(), 1);
        assert!(store
            .save_login(&json!({"auth_mode":"apikey"}), "错误")
            .is_err());
    }

    #[test]
    fn switching_keeps_rotated_credentials_and_never_serializes_secrets_to_ipc() {
        let (_dir, store) = setup();
        write_json(&store.home.join("auth.json"), &auth("a", "refresh-a")).unwrap();
        let a = store.save_current("个人").unwrap().accounts[0].id.clone();
        write_json(&store.home.join("auth.json"), &auth("b", "refresh-b")).unwrap();
        let b = store
            .save_current("工作")
            .unwrap()
            .accounts
            .iter()
            .find(|a| a.label == "工作")
            .unwrap()
            .id
            .clone();
        write_json(
            &store.home.join("auth.json"),
            &auth("b", "refresh-b-rotated"),
        )
        .unwrap();
        store.activate(&a).unwrap();
        store.activate(&b).unwrap();
        assert_eq!(
            store.read_current().unwrap()["tokens"]["refresh_token"],
            "refresh-b-rotated"
        );
        let ipc = serde_json::to_string(&store.snapshot().unwrap()).unwrap();
        assert!(
            !ipc.contains("refresh-b") && !ipc.contains("test-access") && !ipc.contains("tokens")
        );
        store.remove(&b).unwrap();
        assert_eq!(store.read_current().unwrap()["tokens"]["account_id"], "b");
    }

    #[test]
    fn corrupt_store_or_invalid_target_preserves_live_auth() {
        let (_dir, store) = setup();
        write_json(&store.home.join("auth.json"), &auth("a", "refresh-a")).unwrap();
        store.save_current("个人").unwrap();
        let before = fs::read(store.home.join("auth.json")).unwrap();
        assert!(store.activate("missing").is_err());
        fs::write(&store.path, b"broken").unwrap();
        assert!(store.save_current("新名称").is_err());
        assert!(store.activate("missing").is_err());
        assert_eq!(fs::read(store.home.join("auth.json")).unwrap(), before);
        assert_eq!(fs::read(&store.path).unwrap(), b"broken");
    }

    #[test]
    fn storage_mode_is_explicit_and_edit_preserves_existing_config() {
        let (_dir, store) = setup();
        atomic_write(
            &store.home.join("config.toml"),
            b"# keep comment\nmodel = 'example'\ncli_auth_credentials_store = 'keyring'\n",
        )
        .unwrap();
        assert!(store.save_current("个人").is_err());
        store.enable_file_mode().unwrap();
        let config = fs::read_to_string(store.home.join("config.toml")).unwrap();
        assert!(config.contains("# keep comment") && config.contains("model = 'example'"));
        assert_eq!(store.storage_mode().unwrap(), "file");
        assert!(identity(&json!({"auth_mode":"apikey","OPENAI_API_KEY":"test-key"})).is_err());
    }

    #[test]
    fn rejects_conflicting_account_claims_without_echoing_tokens() {
        let token = format!("test.{}.signature", URL_SAFE_NO_PAD.encode(serde_json::to_vec(&json!({
            "https://api.openai.com/auth": {"chatgpt_account_id":"different"}, "sub":"user-a"
        })).unwrap()));
        let mut value = auth("declared", "secret-refresh");
        value["tokens"]["id_token"] = token.clone().into();
        let error = identity(&value).err().unwrap();
        assert!(!error.contains(&token) && !error.contains("secret-refresh"));
    }

    #[test]
    fn same_workspace_with_different_users_remains_separate() {
        let (_dir, store) = setup();
        for subject in ["user-a", "user-b"] {
            let mut value = auth("workspace", "test-refresh");
            value["tokens"]["id_token"] = format!(
                "test.{}.signature",
                URL_SAFE_NO_PAD.encode(serde_json::to_vec(&json!({"sub":subject})).unwrap())
            )
            .into();
            write_json(&store.home.join("auth.json"), &value).unwrap();
            store.save_current(subject).unwrap();
        }
        assert_eq!(store.snapshot().unwrap().accounts.len(), 2);
    }
}
