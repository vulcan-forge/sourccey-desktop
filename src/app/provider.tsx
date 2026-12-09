'use client';

import { AreKeysEqual, localStoragePersistor, queryClient } from '@/hooks/default';
import type { DehydrateOptions, QueryKey } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import React from 'react';
import { RobotStatusProvider } from '@/context/robot-status-context';
import { primeDesktopEnvironmentSettings } from '@/environments/environment';
import { SELECTED_ROBOT_KEY } from '@/hooks/Robot/selected-robot.hook';
import { SELECTED_MODEL_KEY } from '@/hooks/AI/selected-model.hook';
import { DESKTOP_EXTRAS_KEY } from '@/hooks/System/setup-desktop-extras.hook';
import { AUTH_SESSION_KEY } from '@/hooks/Auth/auth-session.hook';
import { setupProcessShutdownListeners } from '@/utils/logs/control-logs/control-logs';

const persistQueries: QueryKey[] = [
    SELECTED_ROBOT_KEY,
    SELECTED_MODEL_KEY,
    DESKTOP_EXTRAS_KEY,
    AUTH_SESSION_KEY,
];
const dehydrateOptions: DehydrateOptions = {
    shouldDehydrateQuery: ({ queryKey }) => {
        for (const key of persistQueries) {
            if (AreKeysEqual(queryKey, key)) return true;
        }
        return false;
    },
};
const persistOptions = {
    persister: localStoragePersistor,
    hydrateOptions: {},
    dehydrateOptions: dehydrateOptions,
};

const REACT_QUERY_STORAGE_KEY = 'REACT_QUERY_OFFLINE_CACHE';
const sensitiveQueryKeys: QueryKey[] = [['access-point', 'password'], ['access-point', 'ssid']];

const scrubSensitivePersistedQueries = () => {
    if (typeof window === 'undefined') return;

    try {
        const raw = window.localStorage.getItem(REACT_QUERY_STORAGE_KEY);
        if (!raw) return;

        const parsed = JSON.parse(raw) as {
            clientState?: { queries?: Array<{ queryKey?: QueryKey }> };
        };

        const queries = parsed?.clientState?.queries;
        if (!Array.isArray(queries)) return;

        const filtered = queries.filter(
            (query) => !sensitiveQueryKeys.some((key) => AreKeysEqual(query?.queryKey, key))
        );

        if (filtered.length !== queries.length) {
            parsed.clientState!.queries = filtered;
            window.localStorage.setItem(REACT_QUERY_STORAGE_KEY, JSON.stringify(parsed));
        }
    } catch {
        // Best-effort scrub only; ignore malformed cache payloads.
    }
};

export default function Provider({ children }: { children: React.ReactNode }) {
    React.useEffect(() => {
        scrubSensitivePersistedQueries();
        for (const key of sensitiveQueryKeys) {
            queryClient.removeQueries({ queryKey: key, exact: true });
        }
        void primeDesktopEnvironmentSettings().catch(error => {
            console.warn("Desktop environment settings could not be loaded:", error);
        });
        void setupProcessShutdownListeners();
    }, []);

    return (
        <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
            <RobotStatusProvider>{children}</RobotStatusProvider>
        </PersistQueryClientProvider>
    );
}
