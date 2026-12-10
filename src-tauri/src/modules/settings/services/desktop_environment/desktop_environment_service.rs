use crate::services::directory::directory_service::DirectoryService;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const PRODUCTION_REST_API_URL: &str = "https://api.studio.vulcanrobotics.ai/v1";
const PRODUCTION_STUDIO_WEB_URL: &str = "https://studio.vulcanrobotics.ai";
const PRODUCTION_UPDATER_MANIFEST_URL: &str =
    "https://sourccey.nyc3.digitaloceanspaces.com/updater/sourccey-desktop/latest.json";

const STAGING_REST_API_URL: &str = "https://api.staging.factory.studio.vulcanrobotics.ai/v1";
const STAGING_STUDIO_WEB_URL: &str = "https://staging.factory.studio.vulcanrobotics.ai";
const STAGING_UPDATER_MANIFEST_URL: &str =
    "https://sourccey-staging.nyc3.cdn.digitaloceanspaces.com/updater/latest.json";

pub const DEFAULT_LOCAL_DESKTOP_REST_API_URL: &str = "http://192.168.1.220:5200/v1";
pub const DEFAULT_LOCAL_DESKTOP_STUDIO_WEB_URL: &str = "http://192.168.1.220:3000";
pub const DEFAULT_LOCAL_DESKTOP_UPDATER_MANIFEST_URL: &str =
    "http://192.168.1.220:3000/latest.json";
const DEFAULT_TELEOP_LOG_LEVEL: &str = "warning";

pub struct DesktopEnvironmentService;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DesktopEnvironment {
    Production,
    Staging,
    Local,
}

impl DesktopEnvironment {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Production => "production",
            Self::Staging => "staging",
            Self::Local => "local",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Production => "Production",
            Self::Staging => "Staging",
            Self::Local => "Developer",
        }
    }

    pub fn badge_label(self) -> Option<&'static str> {
        match self {
            Self::Production => None,
            Self::Staging => Some("STAGING"),
            Self::Local => Some("DEV MODE"),
        }
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim().to_ascii_lowercase().as_str() {
            "production" => Ok(Self::Production),
            "staging" => Ok(Self::Staging),
            "local" | "developer" | "dev" | "custom" => Ok(Self::Local),
            other => Err(format!("Unknown desktop environment '{}'", other)),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopEnvironmentSettings {
    pub environment: String,
    pub display_name: String,
    pub badge_label: Option<String>,
    pub custom_rest_api_url: String,
    pub custom_studio_web_url: String,
    pub custom_updater_manifest_url: String,
    pub rest_api_url: String,
    pub website_api_url: String,
    pub studio_web_url: String,
    pub updater_manifest_url: String,
    pub teleop_log_level: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDesktopEnvironmentSettingsRequest {
    pub environment: String,
    #[serde(alias = "customGraphqlApiUrl")]
    pub custom_rest_api_url: Option<String>,
    pub custom_studio_web_url: Option<String>,
    pub custom_updater_manifest_url: Option<String>,
    pub teleop_log_level: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedDesktopEnvironmentSettings {
    environment: String,
    #[serde(default, alias = "custom_graphql_api_url")]
    custom_rest_api_url: String,
    #[serde(default = "default_local_desktop_studio_web_url")]
    custom_studio_web_url: String,
    #[serde(default)]
    custom_updater_manifest_url: String,
    #[serde(default = "default_teleop_log_level")]
    teleop_log_level: String,
}

fn default_teleop_log_level() -> String {
    DEFAULT_TELEOP_LOG_LEVEL.to_string()
}

fn default_local_desktop_studio_web_url() -> String {
    DEFAULT_LOCAL_DESKTOP_STUDIO_WEB_URL.to_string()
}

impl DesktopEnvironmentService {
    pub fn default_settings() -> DesktopEnvironmentSettings {
        Self::resolve_settings(
            DesktopEnvironment::Production,
            DEFAULT_LOCAL_DESKTOP_REST_API_URL.to_string(),
            DEFAULT_LOCAL_DESKTOP_STUDIO_WEB_URL.to_string(),
            DEFAULT_LOCAL_DESKTOP_UPDATER_MANIFEST_URL.to_string(),
            DEFAULT_TELEOP_LOG_LEVEL.to_string(),
        )
    }

    pub fn get_settings() -> Result<DesktopEnvironmentSettings, String> {
        let path = Self::settings_file_path()?;
        Self::get_settings_from_path(&path)
    }

    pub fn save_settings(
        request: SaveDesktopEnvironmentSettingsRequest,
    ) -> Result<DesktopEnvironmentSettings, String> {
        let path = Self::settings_file_path()?;
        Self::save_settings_to_path(&path, request)
    }

    pub fn current_updater_manifest_url() -> Result<String, String> {
        Ok(Self::get_settings()?.updater_manifest_url)
    }

    fn get_settings_from_path(path: &Path) -> Result<DesktopEnvironmentSettings, String> {
        if !path.exists() {
            return Ok(Self::default_settings());
        }

        let content = fs::read_to_string(path).map_err(|e| {
            format!(
                "Failed to read desktop environment settings {:?}: {}",
                path, e
            )
        })?;
        let persisted = serde_json::from_str::<PersistedDesktopEnvironmentSettings>(&content)
            .map_err(|e| {
                format!(
                    "Failed to parse desktop environment settings {:?}: {}",
                    path, e
                )
            })?;

        let environment = DesktopEnvironment::parse(&persisted.environment)?;
        let (custom_rest_api_url, custom_studio_web_url, custom_updater_manifest_url) =
            match environment {
                DesktopEnvironment::Local => Self::normalize_local_urls(
                    Some(&persisted.custom_rest_api_url),
                    Some(&persisted.custom_studio_web_url),
                    Some(&persisted.custom_updater_manifest_url),
                )?,
                _ => Self::default_local_urls(),
            };

        Ok(Self::resolve_settings(
            environment,
            custom_rest_api_url,
            custom_studio_web_url,
            custom_updater_manifest_url,
            Self::normalize_teleop_log_level(&persisted.teleop_log_level)?,
        ))
    }

    fn save_settings_to_path(
        path: &Path,
        request: SaveDesktopEnvironmentSettingsRequest,
    ) -> Result<DesktopEnvironmentSettings, String> {
        let existing_settings =
            Self::get_settings_from_path(path).unwrap_or_else(|_| Self::default_settings());
        let environment = DesktopEnvironment::parse(&request.environment)?;
        let (custom_rest_api_url, custom_studio_web_url, custom_updater_manifest_url) =
            match environment {
                DesktopEnvironment::Local => Self::normalize_local_urls(
                    request
                        .custom_rest_api_url
                        .as_deref()
                        .or(Some(existing_settings.custom_rest_api_url.as_str())),
                    request
                        .custom_studio_web_url
                        .as_deref()
                        .or(Some(existing_settings.custom_studio_web_url.as_str())),
                    request
                        .custom_updater_manifest_url
                        .as_deref()
                        .or(Some(existing_settings.custom_updater_manifest_url.as_str())),
                )?,
                _ => Self::default_local_urls(),
            };
        let teleop_log_level = Self::normalize_teleop_log_level(
            request
                .teleop_log_level
                .as_deref()
                .unwrap_or(existing_settings.teleop_log_level.as_str()),
        )?;

        let payload = PersistedDesktopEnvironmentSettings {
            environment: environment.as_str().to_string(),
            custom_rest_api_url: custom_rest_api_url.clone(),
            custom_studio_web_url: custom_studio_web_url.clone(),
            custom_updater_manifest_url: custom_updater_manifest_url.clone(),
            teleop_log_level: teleop_log_level.clone(),
        };

        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| {
                format!(
                    "Failed to create desktop environment settings directory {:?}: {}",
                    parent, e
                )
            })?;
        }

        let serialized = serde_json::to_string_pretty(&payload)
            .map_err(|e| format!("Failed to encode desktop environment settings: {}", e))?;
        fs::write(path, serialized).map_err(|e| {
            format!(
                "Failed to write desktop environment settings {:?}: {}",
                path, e
            )
        })?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let perms = fs::Permissions::from_mode(0o600);
            fs::set_permissions(path, perms).map_err(|e| {
                format!(
                    "Failed to secure desktop environment settings file {:?}: {}",
                    path, e
                )
            })?;
        }

        Ok(Self::resolve_settings(
            environment,
            custom_rest_api_url,
            custom_studio_web_url,
            custom_updater_manifest_url,
            teleop_log_level,
        ))
    }

    pub fn normalize_url(value: &str) -> Result<String, String> {
        let raw = value.trim();
        if raw.is_empty() {
            return Err("URL cannot be empty".to_string());
        }

        let with_scheme = if raw.contains("://") {
            raw.to_string()
        } else {
            format!("http://{}", raw)
        };

        let mut parsed =
            Url::parse(&with_scheme).map_err(|e| format!("Invalid URL '{}': {}", raw, e))?;
        let scheme = parsed.scheme();
        if scheme != "http" && scheme != "https" {
            return Err("URL must use http or https".to_string());
        }
        if parsed.host_str().is_none() {
            return Err("URL must include a host or IP address".to_string());
        }

        parsed.set_fragment(None);
        Ok(parsed.to_string().trim_end_matches('/').to_string())
    }

    fn default_local_urls() -> (String, String, String) {
        (
            DEFAULT_LOCAL_DESKTOP_REST_API_URL.to_string(),
            DEFAULT_LOCAL_DESKTOP_STUDIO_WEB_URL.to_string(),
            DEFAULT_LOCAL_DESKTOP_UPDATER_MANIFEST_URL.to_string(),
        )
    }

    pub fn normalize_rest_api_url(value: &str) -> Result<String, String> {
        let normalized = Self::normalize_url(value)?;
        let mut url = Url::parse(&normalized).map_err(|e| e.to_string())?;
        let path = url.path().trim_end_matches('/');
        let prefix = ["/v1/graphql", "/api/v1", "/v1"]
            .iter()
            .find_map(|suffix| path.strip_suffix(*suffix))
            .unwrap_or(path);
        let path = format!("{}/v1", prefix);
        url.set_path(&path);
        url.set_query(None);
        Ok(url.to_string().trim_end_matches('/').to_string())
    }

    fn resolve_settings(
        environment: DesktopEnvironment,
        custom_rest_api_url: String,
        custom_studio_web_url: String,
        custom_updater_manifest_url: String,
        teleop_log_level: String,
    ) -> DesktopEnvironmentSettings {
        let (rest_api_url, studio_web_url, updater_manifest_url) = match environment {
            DesktopEnvironment::Production => (
                PRODUCTION_REST_API_URL.to_string(),
                PRODUCTION_STUDIO_WEB_URL.to_string(),
                PRODUCTION_UPDATER_MANIFEST_URL.to_string(),
            ),
            DesktopEnvironment::Staging => (
                STAGING_REST_API_URL.to_string(),
                STAGING_STUDIO_WEB_URL.to_string(),
                STAGING_UPDATER_MANIFEST_URL.to_string(),
            ),
            DesktopEnvironment::Local => (
                custom_rest_api_url.clone(),
                custom_studio_web_url.clone(),
                custom_updater_manifest_url.clone(),
            ),
        };

        let website_api_url = match environment {
            DesktopEnvironment::Production => "https://api.vulcanrobotics.ai/v1".to_string(),
            DesktopEnvironment::Staging => {
                "https://api.staging.factory.vulcanrobotics.ai/v1".to_string()
            }
            DesktopEnvironment::Local => custom_rest_api_url.clone(),
        };

        DesktopEnvironmentSettings {
            environment: environment.as_str().to_string(),
            display_name: environment.display_name().to_string(),
            badge_label: environment.badge_label().map(str::to_string),
            custom_rest_api_url,
            custom_studio_web_url,
            custom_updater_manifest_url,
            rest_api_url,
            website_api_url,
            studio_web_url,
            updater_manifest_url,
            teleop_log_level,
        }
    }

    fn normalize_teleop_log_level(value: &str) -> Result<String, String> {
        match value.trim().to_ascii_lowercase().as_str() {
            "debug" => Ok("debug".to_string()),
            "info" => Ok("info".to_string()),
            "warning" | "warn" => Ok("warning".to_string()),
            "error" => Ok("error".to_string()),
            other => Err(format!(
                "Invalid teleop log level '{}'. Expected debug, info, warning, or error.",
                other
            )),
        }
    }

    fn normalize_local_urls(
        rest_value: Option<&str>,
        studio_web_value: Option<&str>,
        updater_manifest_value: Option<&str>,
    ) -> Result<(String, String, String), String> {
        Ok((
            Self::normalize_rest_api_url(
                rest_value
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .unwrap_or(DEFAULT_LOCAL_DESKTOP_REST_API_URL),
            )?,
            Self::normalize_url(
                studio_web_value
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .unwrap_or(DEFAULT_LOCAL_DESKTOP_STUDIO_WEB_URL),
            )?,
            Self::normalize_url(
                updater_manifest_value
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .unwrap_or(DEFAULT_LOCAL_DESKTOP_UPDATER_MANIFEST_URL),
            )?,
        ))
    }

    fn settings_file_path() -> Result<PathBuf, String> {
        let cache_dir = DirectoryService::get_lerobot_cache_dir()?;
        Ok(cache_dir.join("settings").join("desktop_environment.json"))
    }
}

#[cfg(test)]
#[path = "tests/desktop_environment_service_tests.rs"]
mod desktop_environment_service_tests;
