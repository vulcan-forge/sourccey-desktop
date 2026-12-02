use super::*;

#[cfg(unix)]
#[test]
fn calibration_readiness_requires_a_runnable_command() {
    use std::os::unix::fs::PermissionsExt;
    let root = std::env::temp_dir().join(format!("vulcan-calibration-check-{}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let python = root.join("python");
    let command = root.join("sourccey-teleop-calibrate");
    assert!(!LocalSetupService::teleop_calibration_is_usable(&python));
    fs::write(&command, "#!/bin/sh\nexit 1\n").unwrap();
    fs::set_permissions(&command, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(!LocalSetupService::teleop_calibration_is_usable(&python));
    fs::write(&command, "#!/bin/sh\n[ \"$1\" = \"--help\" ]\n").unwrap();
    assert!(LocalSetupService::teleop_calibration_is_usable(&python));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn persists_desktop_runtime_progress_and_rejects_concurrent_runs() {
    *DESKTOP_SETUP_PROGRESS.lock().expect("progress lock") = DesktopSetupProgress::default();

    LocalSetupService::begin_desktop_setup("update").expect("runtime update should start");
    assert!(LocalSetupService::begin_desktop_setup("repair").is_err());

    LocalSetupService::record_desktop_progress(&SetupProgress {
        step: "deps".to_string(),
        status: "started".to_string(),
        message: Some("Installing dependencies".to_string()),
    });
    LocalSetupService::record_desktop_log("Resolved 150 packages".to_string());

    let running = LocalSetupService::desktop_setup_progress();
    assert!(running.running);
    assert_eq!(running.action.as_deref(), Some("update"));
    assert_eq!(running.step.as_deref(), Some("deps"));
    assert_eq!(running.percent, 52);
    assert_eq!(running.log, vec!["Resolved 150 packages"]);

    LocalSetupService::finish_desktop_setup(&Ok(()));
    let complete = LocalSetupService::desktop_setup_progress();
    assert!(!complete.running);
    assert_eq!(complete.percent, 100);
    assert_eq!(complete.status.as_deref(), Some("success"));
}

#[cfg(target_os = "linux")]
#[test]
fn setup_commands_remove_appimage_python_environment() {
    let mut command = Command::new("uv");
    LocalSetupService::configure_setup_command_env(&mut command);

    let environment: std::collections::HashMap<OsString, Option<OsString>> = command
        .get_envs()
        .map(|(key, value)| (key.to_owned(), value.map(OsString::from)))
        .collect();
    assert_eq!(environment.get(&OsString::from("PYTHONHOME")), Some(&None));
    assert_eq!(environment.get(&OsString::from("PYTHONPATH")), Some(&None));
    assert_eq!(
        environment.get(&OsString::from("PYTHONIOENCODING")),
        Some(&Some(OsString::from("utf-8")))
    );
    assert_eq!(
        environment.get(&OsString::from("PYTHONUTF8")),
        Some(&Some(OsString::from("1")))
    );
}

#[test]
fn parses_vulcan_semver_tags() {
    assert_eq!(
        LocalSetupService::parse_vulcan_semver("vulcan/0.1.0"),
        Some(SimpleSemver {
            major: 0,
            minor: 1,
            patch: 0
        })
    );
    assert_eq!(
        LocalSetupService::parse_vulcan_semver("vulcan/v1.2.3"),
        Some(SimpleSemver {
            major: 1,
            minor: 2,
            patch: 3
        })
    );
    assert_eq!(
        LocalSetupService::parse_vulcan_semver("vulcan/not-semver"),
        None
    );
    assert_eq!(LocalSetupService::parse_vulcan_semver("0.1.0"), None);
    assert_eq!(LocalSetupService::parse_vulcan_semver("v0.1.0"), None);
}

#[test]
fn extracts_release_tag_from_versioned_archive_url() {
    assert_eq!(
        LocalSetupService::lerobot_tag_from_zip_url(
            "https://cdn.example.com/updater/lerobot-vulcan/lerobot-vulcan_vulcan-0.1.11.zip"
        ),
        Some("vulcan/0.1.11".to_string())
    );
    assert_eq!(
        LocalSetupService::lerobot_tag_from_zip_url(
            "https://cdn.example.com/updater/lerobot-vulcan/lerobot-vulcan_vulcan-1.2.3.zip?cache=1"
        ),
        Some("vulcan/1.2.3".to_string())
    );
    assert_eq!(
        LocalSetupService::lerobot_tag_from_zip_url(
            "https://cdn.example.com/updater/lerobot-vulcan.zip"
        ),
        None
    );
}

#[test]
fn selects_highest_vulcan_semver_and_ignores_other_tags() {
    let selected = LocalSetupService::select_latest_vulcan_tag(vec![
        LatestLerobotTagInfo {
            name: "release/5.0.0".to_string(),
            commit_sha: None,
        },
        LatestLerobotTagInfo {
            name: "1.9.9".to_string(),
            commit_sha: None,
        },
        LatestLerobotTagInfo {
            name: "vulcan/0.1.0".to_string(),
            commit_sha: Some("1111111".to_string()),
        },
        LatestLerobotTagInfo {
            name: "vulcan/0.3.0".to_string(),
            commit_sha: Some("3333333".to_string()),
        },
        LatestLerobotTagInfo {
            name: "vulcan/0.2.5".to_string(),
            commit_sha: Some("2222222".to_string()),
        },
    ]);

    assert_eq!(
        selected,
        Some(LatestLerobotTagInfo {
            name: "vulcan/0.3.0".to_string(),
            commit_sha: Some("3333333".to_string()),
        })
    );
}

#[test]
fn ignores_non_semver_vulcan_tags_when_selecting_latest() {
    let selected = LocalSetupService::select_latest_vulcan_tag(vec![
        LatestLerobotTagInfo {
            name: "vulcan/latest".to_string(),
            commit_sha: None,
        },
        LatestLerobotTagInfo {
            name: "vulcan/release".to_string(),
            commit_sha: None,
        },
        LatestLerobotTagInfo {
            name: "other/1.0.0".to_string(),
            commit_sha: None,
        },
    ]);
    assert_eq!(selected, None);
}

#[test]
fn compares_release_tags_with_semver() {
    assert_eq!(
        LocalSetupService::compare_vulcan_release_tags("vulcan/0.1.0", "vulcan/0.1.0"),
        Some(Ordering::Equal)
    );
    assert_eq!(
        LocalSetupService::compare_vulcan_release_tags("vulcan/0.2.0", "vulcan/0.1.0"),
        Some(Ordering::Greater)
    );
    assert_eq!(
        LocalSetupService::compare_vulcan_release_tags("vulcan/0.1.0", "vulcan/0.2.0"),
        Some(Ordering::Less)
    );
    assert_eq!(
        LocalSetupService::compare_vulcan_release_tags("vulcan/custom", "vulcan/0.2.0"),
        None
    );
}

#[test]
fn selects_archive_only_when_it_matches_the_newest_vulcan_tag() {
    let latest = LatestLerobotTagInfo {
        name: "vulcan/0.4.2".to_string(),
        commit_sha: Some("abc1234".to_string()),
    };
    let manifest = ManifestLerobotReleaseInfo {
        tag: Some("vulcan/0.4.2".to_string()),
        commit: Some("abc1234".to_string()),
        zip_url: Some("https://cdn.example/lerobot-vulcan_vulcan-0.4.2.zip".to_string()),
    };

    assert_eq!(
        LocalSetupService::select_latest_lerobot_archive_url(&latest, &manifest, None),
        Ok("https://cdn.example/lerobot-vulcan_vulcan-0.4.2.zip".to_string())
    );
}

#[test]
fn rejects_archive_when_manifest_lags_newest_vulcan_tag() {
    let latest = LatestLerobotTagInfo {
        name: "vulcan/0.4.2".to_string(),
        commit_sha: Some("abc1234".to_string()),
    };
    let manifest = ManifestLerobotReleaseInfo {
        tag: Some("vulcan/0.4.1".to_string()),
        commit: Some("def5678".to_string()),
        zip_url: Some("https://cdn.example/lerobot-vulcan_vulcan-0.4.1.zip".to_string()),
    };

    let error = LocalSetupService::select_latest_lerobot_archive_url(&latest, &manifest, None)
        .expect_err("a stale manifest must not be installed");
    assert!(error.contains("has not been published"));
}

#[test]
fn resolves_up_to_date_when_current_tag_matches_latest_release() {
    let current_release = CurrentLerobotReleaseInfo {
        source: CurrentLerobotReleaseSource::Marker,
        tag: Some("vulcan/0.3.0".to_string()),
        commit: Some("abc1234".to_string()),
    };
    let latest_release = LatestLerobotTagInfo {
        name: "vulcan/0.3.0".to_string(),
        commit_sha: Some("abc1234".to_string()),
    };
    let manifest_release = ManifestLerobotReleaseInfo {
        tag: Some("vulcan/0.3.0".to_string()),
        commit: Some("abc1234".to_string()),
        zip_url: None,
    };

    let (state, message) = LocalSetupService::resolve_lerobot_release_state(
        &current_release,
        Some(&latest_release),
        Some(&manifest_release),
        true,
    );

    assert_eq!(state, LerobotReleaseState::UpToDate);
    assert_eq!(
        message,
        Some("Your lerobot-vulcan runtime is on the latest released tag.".to_string())
    );
}

#[test]
fn matching_release_marker_cannot_hide_a_broken_runtime() {
    let current = CurrentLerobotReleaseInfo {
        source: CurrentLerobotReleaseSource::Marker,
        tag: Some("vulcan/0.1.20".to_string()),
        commit: Some("abc1234".to_string()),
    };
    let latest = LatestLerobotTagInfo {
        name: "vulcan/0.1.20".to_string(),
        commit_sha: Some("abc1234".to_string()),
    };
    let manifest = ManifestLerobotReleaseInfo {
        tag: Some(latest.name.clone()),
        commit: latest.commit_sha.clone(),
        zip_url: None,
    };

    for (latest, manifest) in [(Some(&latest), Some(&manifest)), (None, None)] {
        let (state, message) =
            LocalSetupService::resolve_lerobot_release_state(&current, latest, manifest, false);
        assert_eq!(state, LerobotReleaseState::UpdateAvailable);
        assert!(message
            .unwrap()
            .contains("cannot launch teleoperator calibration"));
    }
}

#[test]
fn same_tag_with_a_different_commit_requires_a_refresh() {
    let current = CurrentLerobotReleaseInfo {
        source: CurrentLerobotReleaseSource::Marker,
        tag: Some("vulcan/0.1.20".to_string()),
        commit: Some("abc1234".to_string()),
    };
    let latest = LatestLerobotTagInfo {
        name: "vulcan/0.1.20".to_string(),
        commit_sha: Some("def5678".to_string()),
    };
    let manifest = ManifestLerobotReleaseInfo {
        tag: Some(latest.name.clone()),
        commit: latest.commit_sha.clone(),
        zip_url: None,
    };
    let (state, _) = LocalSetupService::resolve_lerobot_release_state(
        &current,
        Some(&latest),
        Some(&manifest),
        true,
    );
    assert_eq!(state, LerobotReleaseState::UpdateAvailable);
}

#[test]
fn staging_released_source_replaces_old_dependency_pins_without_reusing_a_venv() {
    use std::io::Write;
    let root = std::env::temp_dir().join(format!("vulcan-runtime-stage-{}", uuid::Uuid::now_v7()));
    fs::create_dir_all(&root).unwrap();
    let archive_path = root.join("release.zip");
    let mut archive = zip::ZipWriter::new(fs::File::create(&archive_path).unwrap());
    for (path, content) in [
        ("lerobot-vulcan/pyproject.toml", "tag = '0.2.4.dev12'"),
        ("lerobot-vulcan/uv.lock", "version = '0.2.4.dev12'"),
        ("lerobot-vulcan/src/lerobot/__init__.py", ""),
    ] {
        archive
            .start_file(path, zip::write::FileOptions::default())
            .unwrap();
        archive.write_all(content.as_bytes()).unwrap();
    }
    archive.finish().unwrap();
    let staging = root.join("staging");
    let stale = staging.join("lerobot-vulcan");
    fs::create_dir_all(stale.join(".venv")).unwrap();
    fs::write(stale.join("pyproject.toml"), "tag = '0.2.4.dev9'").unwrap();

    let source = LocalSetupService::stage_lerobot_source(&archive_path, &staging).unwrap();
    assert!(fs::read_to_string(source.join("pyproject.toml"))
        .unwrap()
        .contains("dev12"));
    assert!(!source.join(".venv").exists());

    let invalid_zip = root.join("invalid.zip");
    zip::ZipWriter::new(fs::File::create(&invalid_zip).unwrap())
        .finish()
        .unwrap();
    assert!(
        LocalSetupService::stage_lerobot_source(&invalid_zip, &staging)
            .unwrap_err()
            .contains("missing lerobot-vulcan/pyproject.toml")
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn resolves_update_available_when_current_tag_is_behind() {
    let current_release = CurrentLerobotReleaseInfo {
        source: CurrentLerobotReleaseSource::Marker,
        tag: Some("vulcan/0.2.0".to_string()),
        commit: Some("abc1234".to_string()),
    };
    let latest_release = LatestLerobotTagInfo {
        name: "vulcan/0.3.0".to_string(),
        commit_sha: Some("def5678".to_string()),
    };
    let manifest_release = ManifestLerobotReleaseInfo {
        tag: Some("vulcan/0.3.0".to_string()),
        commit: Some("def5678".to_string()),
        zip_url: None,
    };

    let (state, message) = LocalSetupService::resolve_lerobot_release_state(
        &current_release,
        Some(&latest_release),
        Some(&manifest_release),
        true,
    );

    assert_eq!(state, LerobotReleaseState::UpdateAvailable);
    assert_eq!(
        message,
        Some("A newer lerobot-vulcan runtime release tag is available: vulcan/0.3.0.".to_string())
    );
}

#[test]
fn resolves_custom_build_for_untagged_git_checkout() {
    let current_release = CurrentLerobotReleaseInfo {
        source: CurrentLerobotReleaseSource::GitUntagged,
        tag: None,
        commit: Some("abc1234".to_string()),
    };
    let latest_release = LatestLerobotTagInfo {
        name: "vulcan/0.3.0".to_string(),
        commit_sha: Some("def5678".to_string()),
    };
    let manifest_release = ManifestLerobotReleaseInfo {
        tag: Some("vulcan/0.3.0".to_string()),
        commit: Some("def5678".to_string()),
        zip_url: None,
    };

    let (state, message) = LocalSetupService::resolve_lerobot_release_state(
        &current_release,
        Some(&latest_release),
        Some(&manifest_release),
        true,
    );

    assert_eq!(state, LerobotReleaseState::CustomBuild);
    assert_eq!(
        message,
        Some("This runtime is on an untagged local checkout.".to_string())
    );
}

#[test]
fn resolves_unknown_when_manifest_is_missing_release_tag() {
    let current_release = CurrentLerobotReleaseInfo {
        source: CurrentLerobotReleaseSource::Marker,
        tag: Some("vulcan/0.2.0".to_string()),
        commit: Some("abc1234".to_string()),
    };
    let latest_release = LatestLerobotTagInfo {
        name: "vulcan/0.3.0".to_string(),
        commit_sha: Some("def5678".to_string()),
    };
    let manifest_release = ManifestLerobotReleaseInfo {
        tag: None,
        commit: Some("def5678".to_string()),
        zip_url: None,
    };

    let (state, message) = LocalSetupService::resolve_lerobot_release_state(
        &current_release,
        Some(&latest_release),
        Some(&manifest_release),
        true,
    );

    assert_eq!(state, LerobotReleaseState::Unknown);
    assert_eq!(
        message,
        Some(
            "Release metadata is incomplete because latest.json is missing modules.lerobot-vulcan.tag."
                .to_string()
        )
    );
}

#[test]
fn reuses_cached_latest_tag_inside_ttl() {
    let mut cache: Option<LerobotTagCacheEntry> = None;
    let start = Instant::now();
    let mut fetch_calls = 0;

    let first = LocalSetupService::resolve_latest_tag_with_cache(&mut cache, start, || {
        fetch_calls += 1;
        Ok(Some(LatestLerobotTagInfo {
            name: "vulcan/0.2.0".to_string(),
            commit_sha: Some("abc1234".to_string()),
        }))
    })
    .expect("first cache resolution should succeed");
    assert_eq!(
        first,
        Some(LatestLerobotTagInfo {
            name: "vulcan/0.2.0".to_string(),
            commit_sha: Some("abc1234".to_string()),
        })
    );
    assert_eq!(fetch_calls, 1);

    let second = LocalSetupService::resolve_latest_tag_with_cache(
        &mut cache,
        start + Duration::from_secs(60),
        || {
            fetch_calls += 1;
            Ok(Some(LatestLerobotTagInfo {
                name: "vulcan/0.9.0".to_string(),
                commit_sha: Some("def5678".to_string()),
            }))
        },
    )
    .expect("second cache resolution should reuse cache");
    assert_eq!(
        second,
        Some(LatestLerobotTagInfo {
            name: "vulcan/0.2.0".to_string(),
            commit_sha: Some("abc1234".to_string()),
        })
    );
    assert_eq!(fetch_calls, 1);

    let third = LocalSetupService::resolve_latest_tag_with_cache(
        &mut cache,
        start + LocalSetupService::LEROBOT_TAG_CACHE_TTL + Duration::from_secs(1),
        || {
            fetch_calls += 1;
            Ok(Some(LatestLerobotTagInfo {
                name: "vulcan/0.9.0".to_string(),
                commit_sha: Some("def5678".to_string()),
            }))
        },
    )
    .expect("third cache resolution should refresh after ttl");
    assert_eq!(
        third,
        Some(LatestLerobotTagInfo {
            name: "vulcan/0.9.0".to_string(),
            commit_sha: Some("def5678".to_string()),
        })
    );
    assert_eq!(fetch_calls, 2);
}

#[test]
fn normalizes_real_git_commits_and_rejects_tags() {
    assert_eq!(
        LocalSetupService::normalize_git_commit_sha("ABCDEF1234"),
        Some("abcdef1234".to_string())
    );
    assert_eq!(
        LocalSetupService::normalize_git_commit_sha("vulcan/0.3.0"),
        None
    );
}

#[test]
fn downloaded_archive_supersedes_stale_release_metadata() {
    let marker = LocalSetupService::marker_for_installed_source(
        Some("https://cdn.example/lerobot-vulcan_vulcan-0.1.20.zip"),
        Some("vulcan/0.1.15".to_string()),
        Some("abc1234".to_string()),
        Some(LerobotCommitMarker {
            commit: "def5678".to_string(),
            tag: Some("vulcan/0.1.15".to_string()),
        }),
    )
    .unwrap();
    assert_eq!(marker.tag.as_deref(), Some("vulcan/0.1.20"));
    // The archive URL proves the tag, not a Git commit.
    assert_eq!(marker.commit, "vulcan/0.1.20");
}

#[test]
fn dependency_repair_does_not_label_old_source_as_the_latest_release() {
    let marker = LocalSetupService::marker_for_installed_source(
        None,
        None,
        None,
        Some(LerobotCommitMarker {
            commit: "abc1234".to_string(),
            tag: Some("vulcan/0.1.15".to_string()),
        }),
    )
    .unwrap();
    assert_eq!(marker.tag.as_deref(), Some("vulcan/0.1.15"));
    assert_eq!(marker.commit, "abc1234");
    assert!(LocalSetupService::marker_for_installed_source(None, None, None, None).is_none());
}

#[test]
fn uv_venv_args_pin_python_312() {
    assert_eq!(
        LocalSetupService::uv_venv_args(),
        ["venv", "--clear", "--python", "3.12"]
    );
}

#[test]
fn uv_pip_install_args_target_specific_python_and_extra() {
    #[cfg(windows)]
    let python_path = Path::new("C:\\venv\\Scripts\\python.exe");
    #[cfg(not(windows))]
    let python_path = Path::new("/tmp/venv/bin/python");

    let mut expected = vec![
        "pip".to_string(),
        "install".to_string(),
        "--python".to_string(),
        python_path.to_string_lossy().to_string(),
    ];
    #[cfg(windows)]
    {
        expected.push("--only-binary".to_string());
        expected.push("numpy".to_string());
    }
    expected.push("-e".to_string());
    expected.push(".[sourccey-desktop,xvla]".to_string());

    assert_eq!(
        LocalSetupService::uv_pip_install_args(python_path, Some("sourccey-desktop,xvla"), false,),
        expected
    );
}

#[test]
fn uv_no_cache_retry_args_bypass_a_corrupt_git_checkout() {
    #[cfg(windows)]
    let python_path = Path::new("C:\\venv\\Scripts\\python.exe");
    #[cfg(not(windows))]
    let python_path = Path::new("/tmp/venv/bin/python");

    let args = LocalSetupService::uv_pip_install_args(python_path, Some("sourccey-desktop"), true);
    assert_eq!(&args[..3], ["pip", "install", "--no-cache"]);
}

#[test]
fn xvla_transformers_repair_targets_the_runtime_python() {
    #[cfg(windows)]
    let python_path = Path::new("C:\\venv\\Scripts\\python.exe");
    #[cfg(not(windows))]
    let python_path = Path::new("/tmp/venv/bin/python");

    assert_eq!(
        LocalSetupService::uv_transformers_repair_args(python_path),
        vec![
            "pip".to_string(),
            "install".to_string(),
            "--python".to_string(),
            python_path.to_string_lossy().to_string(),
            "--reinstall-package".to_string(),
            "transformers".to_string(),
            "transformers>=5.4.0,<5.6.0".to_string(),
        ]
    );
}

#[test]
fn identifies_only_uv_git_checkout_collisions_for_clean_retry() {
    assert!(LocalSetupService::is_uv_git_checkout_collision(
        "Git operation failed: fatal: destination path 'checkout' already exists and is not an empty directory."
    ));
    assert!(!LocalSetupService::is_uv_git_checkout_collision(
        "Failed to build lerobot-robot-sourccey because compilation failed"
    ));
}

#[test]
fn sourccey_install_profiles_are_role_specific() {
    assert_eq!(
        LocalSetupService::SOURCCEY_DESKTOP_RUNTIME_EXTRA,
        "sourccey-desktop"
    );
    assert_eq!(
        LocalSetupService::SOURCCEY_DESKTOP_EXTRA,
        "sourccey-desktop,xvla"
    );
}
