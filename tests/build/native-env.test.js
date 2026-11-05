const { describe, expect, test } = require('bun:test');
const { nativeEnvironment } = require('../../scripts/build/native-env');

describe('native Linux environment', () => {
    test('removes Snap GTK and GIO module locations, including per-user caches', () => {
        expect(nativeEnvironment({
            GTK_PATH: '/snap/code/274/usr/lib/gtk-3.0:/opt/gtk',
            GIO_MODULE_DIR: '/home/user/snap/code/common/.cache/gio-modules',
            GDK_PIXBUF_MODULE_FILE: '/home/user/snap/code/common/.cache/loaders.cache',
            GDK_PIXBUF_MODULEDIR: '/snap/code/274/usr/lib/loaders',
            GTK_IM_MODULE_FILE: '/home/user/snap/code/common/.cache/immodules.cache',
            GTK_EXE_PREFIX: '/snap/code/274/usr',
            GIO_EXTRA_MODULES: '/var/lib/snapd/snap/code/current/modules:/opt/gio',
            DISPLAY: ':0',
            XDG_RUNTIME_DIR: '/run/user/1001',
        }, 'linux')).toEqual({
            GTK_PATH: '/opt/gtk', GIO_EXTRA_MODULES: '/opt/gio',
            DISPLAY: ':0', XDG_RUNTIME_DIR: '/run/user/1001',
        });
    });

    test('removes Snap libraries while preserving host paths and unrelated variables', () => {
        const original = {
            LD_LIBRARY_PATH: '/snap/core20/current/lib/x86_64-linux-gnu:/opt/cuda/lib64:/var/lib/snapd/snap/core22/current/lib',
            LD_PRELOAD: '/snap/code/current/lib.so /opt/custom.so',
            DISPLAY: ':0',
        };
        expect(nativeEnvironment(original, 'linux')).toEqual({
            LD_LIBRARY_PATH: '/opt/cuda/lib64', LD_PRELOAD: '/opt/custom.so', DISPLAY: ':0',
        });
        expect(original.LD_PRELOAD).toContain('/snap/code/');
    });

    test('unsets variables containing only Snap libraries', () => {
        expect(nativeEnvironment({ LD_LIBRARY_PATH: '/snap/core20/current/lib' }, 'linux')).toEqual({});
    });

    test('preserves other environments', () => {
        const env = { LD_LIBRARY_PATH: '/opt/lib:', LD_PRELOAD: 'custom.so' };
        expect(nativeEnvironment(env, 'linux')).toEqual(env);
        const snap = { LD_LIBRARY_PATH: '/snap/core20/current/lib' };
        expect(nativeEnvironment(snap, 'darwin')).toEqual(snap);
    });
});
