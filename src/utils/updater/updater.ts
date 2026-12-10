import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { confirm, message } from '@tauri-apps/plugin-dialog';

type InstallDesktopUpdateOptions = {
    expectedVersion?: string | null;
    onLog?: (message: string) => void;
};

export type DesktopAppInstallProgress = {
    running: boolean;
    percent: number;
    logs: string[];
    error: string | null;
};

let installProgress: DesktopAppInstallProgress = { running: false, percent: 0, logs: [], error: null };
let activeInstall: Promise<boolean> | null = null;
const installProgressListeners = new Set<() => void>();

const updateInstallProgress = (update: Partial<DesktopAppInstallProgress>) => {
    installProgress = { ...installProgress, ...update };
    installProgressListeners.forEach((listener) => listener());
};

export const getDesktopAppInstallProgress = () => installProgress;
export const subscribeToDesktopAppInstallProgress = (listener: () => void) => {
    installProgressListeners.add(listener);
    return () => installProgressListeners.delete(listener);
};

const runDesktopUpdate = async (options?: InstallDesktopUpdateOptions): Promise<boolean> => {
    const log = (message: string) => {
        updateInstallProgress({ logs: [...installProgress.logs, message].slice(-2_000) });
        options?.onLog?.(message);
    };
    try {
        log('Checking the configured updater endpoint...');
        const update = await invoke<{ status: string; version?: string; currentVersion?: string; notes?: string }>('desktop_updates', { action: 'check' });
        if (update.status === 'current') {
            log('No desktop app update is available.');
            await message('No desktop app update is currently available.', {
                title: 'Up To Date',
                kind: 'info',
            });
            return false;
        }

        const expectedVersion = options?.expectedVersion?.trim();
        log(`Updater found version ${update.version} (currently ${update.currentVersion}).`);
        if (expectedVersion && update.version !== expectedVersion) {
            log(`Update metadata changed from ${expectedVersion} to ${update.version}; installation was stopped.`);
            await message(
                `A newer update (${update.version}) is now available. Please click update again to install the newest version.`,
                {
                    title: 'Update Refreshed',
                    kind: 'info',
                }
            );
            return false;
        }

        const shouldInstall = await confirm(
            `Install desktop update ${update.version}?${update.notes ? `\n\n${update.notes}` : ''}`,
            'Desktop Update'
        );
        if (!shouldInstall) { log('Update cancelled.'); return false; }

        const stopProgress = await listen<{ received: number; total?: number }>('desktop-update-progress', ({ payload }) => {
            if (payload.total) updateInstallProgress({ percent: Math.min(90, Math.floor(payload.received / payload.total * 90)) });
        });
        try {
            await invoke('desktop_updates', { action: 'download' });
        } finally { stopProgress(); }
        updateInstallProgress({ percent: 95 });
        log('Signature verified. Installing and restarting…');
        // The native command blocks installation while robot controls are active.
        await invoke('desktop_updates', { action: 'install' });
        return true;
    } catch (error) {
        const errorText = error instanceof Error ? error.message : String(error);
        updateInstallProgress({ error: errorText });
        log(`Update failed: ${errorText}`);
        await message(`Failed to install desktop update.\n\n${errorText}`, {
            title: 'Update Failed',
            kind: 'error',
        });
        return false;
    }
};

export const installAvailableDesktopUpdate = (options?: InstallDesktopUpdateOptions): Promise<boolean> => {
    if (activeInstall) return activeInstall;

    updateInstallProgress({ running: true, percent: 0, logs: [], error: null });
    activeInstall = runDesktopUpdate(options).finally(() => {
        updateInstallProgress({ running: false });
        activeInstall = null;
    });
    return activeInstall;
};
