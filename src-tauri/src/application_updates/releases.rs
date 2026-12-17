use reqwest::{Client, StatusCode, header};
use semver::Version;
use serde::Deserialize;

use super::{SoftwareUpdateError, UPDATE_CHECK_TIMEOUT};
use crate::release_path::Releases;

const PAGE_SIZE: usize = 100;

pub(super) struct ReleaseSource {
    pub api: String,
    pub downloads: String,
}

impl ReleaseSource {
    pub fn github() -> Self {
        #[cfg(debug_assertions)]
        if let Ok(endpoint) = std::env::var("APLENA_UPDATER_TEST_ENDPOINT")
            && let Ok(url) = url::Url::parse(&endpoint)
        {
            let origin = url.origin().ascii_serialization();
            return Self {
                api: format!("{origin}/repos/Morton-Li/Aplena/releases"),
                downloads: format!("{origin}/Morton-Li/Aplena/releases/download"),
            };
        }
        Self {
            api: "https://api.github.com/repos/Morton-Li/Aplena/releases".into(),
            downloads: "https://github.com/Morton-Li/Aplena/releases/download".into(),
        }
    }

    pub fn manifest(&self, version: &Version) -> String {
        format!("{}/v{version}/latest.json", self.downloads)
    }

    pub fn archive(&self, version: &Version, target: &str) -> Result<String, SoftwareUpdateError> {
        let arch = match target {
            "darwin-aarch64" => "arm64",
            "darwin-x86_64" => "x86_64",
            _ => {
                return Err(SoftwareUpdateError::new(
                    "UPDATE_ARCHITECTURE_UNSUPPORTED",
                    "error.update_architecture_unsupported",
                ));
            }
        };
        Ok(format!(
            "{}/v{version}/Aplena-v{version}-macos-{arch}.app.tar.gz",
            self.downloads
        ))
    }

    pub async fn load(&self) -> Result<Releases, SoftwareUpdateError> {
        tokio::time::timeout(UPDATE_CHECK_TIMEOUT, self.list_pages())
            .await
            .map_err(|_| timeout_error())?
    }

    async fn list_pages(&self) -> Result<Releases, SoftwareUpdateError> {
        // The updater plugin normally initializes ring on its first manifest
        // request. The GitHub release list is now fetched before that request.
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let client = Client::builder()
            .user_agent("Aplena-Updater")
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(request_error)?;
        let mut releases = Releases::default();
        let mut page = 1;
        loop {
            let response = client
                .get(format!("{}?per_page={PAGE_SIZE}&page={page}", self.api))
                .header(header::ACCEPT, "application/vnd.github+json")
                .send()
                .await
                .map_err(request_error)?;
            match response.status() {
                StatusCode::OK => {}
                StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => {
                    return Err(SoftwareUpdateError::new(
                        "UPDATE_RELEASES_LIMITED",
                        "error.update_releases_limited",
                    ));
                }
                _ => return Err(network_error()),
            }
            // Only read the presence of a next page. Construct all requests
            // against our own fixed repository, never a URL from the payload.
            let more = response
                .headers()
                .get_all(header::LINK)
                .iter()
                .any(|v| v.to_str().is_ok_and(|text| text.contains("rel=\"next\"")));
            let entries = response
                .json::<Vec<GitHubRelease>>()
                .await
                .map_err(request_error)?;
            let count = entries.len();
            for entry in entries {
                if !entry.draft && !entry.prerelease && entry.published_at.is_some() {
                    releases.add_tag(&entry.tag_name);
                }
            }
            if !more && count < PAGE_SIZE {
                return Ok(releases);
            }
            if count == 0 || count > PAGE_SIZE {
                return Err(path_error());
            }
            page += 1;
        }
    }
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    published_at: Option<String>,
}

pub(super) fn path_error() -> SoftwareUpdateError {
    SoftwareUpdateError::new("UPDATE_PATH_UNAVAILABLE", "error.update_path_unavailable")
}

fn timeout_error() -> SoftwareUpdateError {
    SoftwareUpdateError::new("UPDATE_CHECK_TIMEOUT", "error.update_check_timeout")
}

fn network_error() -> SoftwareUpdateError {
    SoftwareUpdateError::new(
        "UPDATE_CHECK_NETWORK_FAILED",
        "error.update_check_network_failed",
    )
}

fn request_error(error: reqwest::Error) -> SoftwareUpdateError {
    if error.is_timeout() {
        timeout_error()
    } else if error.is_decode() {
        path_error()
    } else {
        network_error()
    }
}
