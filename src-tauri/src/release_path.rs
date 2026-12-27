use std::collections::BTreeMap;

use semver::Version;

/// One published stable tip for each (major, minor). The updater uses live
/// releases. First launch uses the same policy with the list frozen at build time.
#[derive(Default)]
pub(crate) struct Releases(BTreeMap<(u64, u64), Version>);

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PathError {
    MissingSeries,
    Downgrade,
}

fn series(version: &Version) -> (u64, u64) {
    (version.major, version.minor)
}

impl Releases {
    pub(crate) fn add_tag(&mut self, tag: &str) {
        let Some(version) = tag.strip_prefix('v').and_then(|v| Version::parse(v).ok()) else {
            return;
        };
        if !version.pre.is_empty() || !version.build.is_empty() {
            return;
        }
        let key = series(&version);
        if self.0.get(&key).is_none_or(|tip| tip < &version) {
            self.0.insert(key, version);
        }
    }

    pub(crate) fn from_tags(tags: &str) -> Self {
        let mut releases = Self::default();
        for tag in tags.split(',') {
            releases.add_tag(tag);
        }
        releases
    }

    fn following(&self, version: &Version) -> Option<&Version> {
        self.0.get(&(version.major, version.minor.checked_add(1)?))
    }

    fn has_later_minor(&self, version: &Version) -> bool {
        self.0
            .keys()
            .any(|&(major, minor)| major == version.major && minor > version.minor)
    }

    /// A missing release or a gap never authorizes a jump to a later series.
    pub(crate) fn update(&self, current: &Version) -> Result<Option<&Version>, PathError> {
        let tip = self
            .0
            .get(&series(current))
            .ok_or(PathError::MissingSeries)?;
        if current > tip || !current.pre.is_empty() || !current.build.is_empty() {
            return Err(PathError::MissingSeries);
        }
        if current < tip {
            return Ok(Some(tip));
        }
        if let Some(next) = self.following(current) {
            return Ok(Some(next));
        }
        if self.has_later_minor(current) {
            return Err(PathError::MissingSeries);
        }
        Ok(None)
    }

    /// A user-selected installer can cross a major boundary only from the
    /// previous major's final series to the new major's first series.
    pub(crate) fn required_before<'a>(
        &'a self,
        previous: &Version,
        installed: &Version,
    ) -> Result<Option<&'a Version>, PathError> {
        if previous > installed {
            return Err(PathError::Downgrade);
        }
        if series(previous) == series(installed) {
            return Ok(None);
        }
        let tip = self
            .0
            .get(&series(previous))
            .ok_or(PathError::MissingSeries)?;
        // A later backport may have been published after this installer was built.
        if previous < tip {
            return Ok(Some(tip));
        }
        if previous.major == installed.major
            && previous.minor.checked_add(1) == Some(installed.minor)
        {
            return Ok(None);
        }
        if let Some(next) = self.following(previous) {
            return Ok(Some(next));
        }
        if previous.major == installed.major || self.has_later_minor(previous) {
            return Err(PathError::MissingSeries);
        }
        let next_major = previous
            .major
            .checked_add(1)
            .ok_or(PathError::MissingSeries)?;
        if series(installed) == (next_major, 0) {
            return Ok(None);
        }
        self.0
            .get(&(next_major, 0))
            .map(Some)
            .ok_or(PathError::MissingSeries)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn version(value: &str) -> Version {
        Version::parse(value).unwrap()
    }

    #[test]
    fn numeric_tips_drive_both_update_paths_without_a_fixed_bridge() {
        let releases = Releases::from_tags(
            "v1.4.1,v1.3.10,v1.3.9,v1.2.7,v1.4.0,v1.3.11-rc.1,v1.3.12+meta,v1.3.01,1.3.20,v1.5.0,v2.0.0",
        );
        for (from, expected) in [
            ("1.2.5", "1.2.7"),
            ("1.2.7", "1.3.10"),
            ("1.3.9", "1.3.10"),
            ("1.3.10", "1.4.1"),
            ("1.4.1", "1.5.0"),
        ] {
            let source = version(from);
            let target = version(expected);
            assert_eq!(releases.update(&source), Ok(Some(&target)));
            assert_eq!(releases.required_before(&source, &target), Ok(None));
        }
        assert_eq!(releases.update(&version("1.5.0")), Ok(None));
        for (from, required) in [("1.3.8", "1.3.10"), ("1.3.10", "1.4.1")] {
            assert_eq!(
                releases.required_before(&version(from), &version("1.5.0")),
                Ok(Some(&version(required)))
            );
        }
        assert_eq!(
            releases.required_before(&version("1.3.11"), &version("1.4.1")),
            Ok(None)
        );
        assert_eq!(
            releases.required_before(&version("1.4.1"), &version("1.3.10")),
            Err(PathError::Downgrade)
        );
    }

    #[test]
    fn a_new_major_is_manual_and_cannot_skip_its_first_series() {
        let releases = Releases::from_tags("v1.3.2,v1.4.0,v2.0.3,v2.1.1");
        assert_eq!(releases.update(&version("1.4.0")), Ok(None));
        assert_eq!(
            releases.required_before(&version("1.3.2"), &version("2.0.0")),
            Ok(Some(&version("1.4.0")))
        );
        assert_eq!(
            releases.required_before(&version("1.4.0"), &version("2.0.0")),
            Ok(None)
        );
        assert_eq!(
            releases.required_before(&version("1.4.0"), &version("2.1.1")),
            Ok(Some(&version("2.0.3")))
        );
    }

    #[test]
    fn absent_or_incomplete_series_cannot_authorize_a_jump() {
        let releases = Releases::from_tags("v1.3.0,v1.5.0");
        for source in ["1.3.0", "1.3.1", "1.4.0"] {
            assert_eq!(
                releases.update(&version(source)),
                Err(PathError::MissingSeries)
            );
        }
        assert_eq!(
            releases.required_before(&version("1.3.0"), &version("1.5.0")),
            Err(PathError::MissingSeries)
        );
        assert_eq!(
            releases.required_before(&version("1.3.0"), &version("1.4.0")),
            Ok(None)
        );
    }
}
