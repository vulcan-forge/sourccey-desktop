// Native host binaries must not load glibc libraries from an editor's Snap runtime.
function nativeEnvironment(environment = process.env, platform = process.platform) {
    const result = { ...environment };
    if (platform !== 'linux') return result;

    const isSnapPath = (entry) => /(^|\/)snap\//.test(entry);
    for (const key of ['LD_LIBRARY_PATH', 'LD_PRELOAD', 'GTK_PATH', 'GIO_EXTRA_MODULES']) {
        if (!result[key]) continue;
        const entries = result[key].split(key === 'LD_PRELOAD' ? /[:\s]+/ : ':');
        const filtered = entries.filter((entry) => !isSnapPath(entry));
        if (filtered.length === entries.length) continue;
        if (filtered.length && filtered.some(Boolean)) result[key] = filtered.join(':');
        else delete result[key];
    }
    for (const key of [
        'GTK_EXE_PREFIX', 'GTK_DATA_PREFIX', 'GIO_MODULE_DIR',
        'GDK_PIXBUF_MODULE_FILE', 'GDK_PIXBUF_MODULEDIR',
        'GTK_IM_MODULE_FILE', 'GTK_IM_MODULE_FILE_4',
    ]) {
        if (result[key] && isSnapPath(result[key])) delete result[key];
    }
    return result;
}

module.exports = { nativeEnvironment };
