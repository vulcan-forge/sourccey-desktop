//! Check the interactive session independently of WebView keyboard focus.
#[cfg(windows)]
pub(super) fn unlocked() -> bool {
    use windows_sys::Win32::System::RemoteDesktop::{
        WTSFreeMemory, WTSQuerySessionInformationW, WTSActive,
        WTSSessionInfoEx, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK, WTSINFOEXW,
    };
    let mut buffer = std::ptr::null_mut();
    let mut bytes = 0;
    // SAFETY: WTS allocates the result for this process's terminal session.
    // Check length and the union tag before reading. Never retain user details.
    unsafe {
        if WTSQuerySessionInformationW(
            std::ptr::null_mut(), WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buffer, &mut bytes,
        ) == 0 || buffer.is_null() {
            return false;
        }
        let active = if (bytes as usize) >= std::mem::size_of::<WTSINFOEXW>() {
            let info = &*buffer.cast::<WTSINFOEXW>();
            info.Level == 1 && info.Data.WTSInfoExLevel1.SessionState == WTSActive
                && info.Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_UNLOCK as i32
        } else {
            false
        };
        WTSFreeMemory(buffer.cast());
        active
    }
}

#[cfg(not(windows))]
pub(super) fn unlocked() -> bool {
    false // The managed Whisper package currently requires Windows.
}

#[cfg(all(test,windows))]
#[test]
#[ignore = "requires an unlocked interactive Windows desktop"]
fn detects_interactive_session() {
    assert!(unlocked());
}
