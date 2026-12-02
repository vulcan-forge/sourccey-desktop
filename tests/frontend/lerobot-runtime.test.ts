// @ts-nocheck
import { describe, expect, it } from 'bun:test';
import {
    formatLerobotRuntimeVersionLabel,
    getLerobotRuntimeStatusMessage,
    getLerobotRuntimeSetupAction,
    isLerobotRuntimeUpdateAvailable,
} from '../../src/utils/updater/lerobot-runtime';

describe('lerobot runtime updater helpers', () => {
    it('refreshes source for a runtime update even when setup is incomplete', () => {
        const status = {
            state: 'update_available',
            upToDate: false,
            currentTag: 'vulcan/0.1.20',
            latestTag: 'vulcan/0.1.20',
            message: 'The robot runtime is incomplete or cannot launch teleoperator calibration. Update the runtime to finish setup.',
        };
        expect(isLerobotRuntimeUpdateAvailable(status)).toBe(true);
        expect(getLerobotRuntimeSetupAction(status)).toBe('update');
        expect(getLerobotRuntimeStatusMessage(status)).toBe(status.message);
        expect(getLerobotRuntimeSetupAction({ state: 'up_to_date', upToDate: true })).toBe('repair');
    });
    it('shows the navbar update state only for tagged release updates', () => {
        expect(
            isLerobotRuntimeUpdateAvailable({
                state: 'update_available',
                upToDate: false,
            })
        ).toBe(true);

        expect(
            isLerobotRuntimeUpdateAvailable({
                state: 'custom_build',
                upToDate: false,
            })
        ).toBe(false);
    });

    it('returns neutral custom-build messaging', () => {
        expect(
            getLerobotRuntimeStatusMessage({
                state: 'custom_build',
                upToDate: false,
                message: 'This runtime is on an untagged local checkout.',
            })
        ).toBe('This runtime is on an untagged local checkout.');
    });

    it('returns manifest-warning messaging for unknown release metadata', () => {
        expect(
            getLerobotRuntimeStatusMessage({
                state: 'unknown',
                upToDate: false,
                message: 'Release metadata is incomplete because latest.json is missing modules.lerobot-vulcan.tag.',
            })
        ).toBe('Release metadata is incomplete because latest.json is missing modules.lerobot-vulcan.tag.');
    });

    it('formats runtime version labels from tags and commit fallbacks', () => {
        expect(formatLerobotRuntimeVersionLabel('vulcan/0.1.4', null)).toBe('0.1.4');
        expect(formatLerobotRuntimeVersionLabel(null, 'abcdef1234567890')).toBe('abcdef1234');
    });
});
