use std::path::PathBuf;

pub const REMOTE_HOME_DIR: &str = "/home/sourccey";
/// Helper function to get remote home dir as PathBuf
#[allow(dead_code)]
pub fn get_remote_home_dir() -> PathBuf {
    PathBuf::from(REMOTE_HOME_DIR)
}
