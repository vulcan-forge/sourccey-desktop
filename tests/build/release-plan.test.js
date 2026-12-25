const { test, expect } = require('bun:test');
const { readFileSync } = require('node:fs');
const { plan } = require('../../scripts/release/plan');

const push = tag => ({ EVENT: 'push', REF: `refs/tags/${tag}`, REF_NAME: tag });

test('only new stable version tags start the release pipeline', () => {
    const workflow = Bun.YAML.parse(readFileSync('.github/workflows/desktop-release.yml', 'utf8'));
    expect(workflow.on).toEqual({ push: { tags: [
        'v[0-9]+.[0-9]+.[0-9]+', '!v0[0-9]+.*.*', '!v*.0[0-9]+.*', '!v*.*.0[0-9]+',
    ] } });
    expect(workflow.jobs.prepare.if).toBe('github.event.created && !github.event.deleted');
    expect(workflow.jobs.publish.needs).toEqual(['prepare', 'native']);
});

test('release versions come from the pushed tag', () => {
    for (const tag of ['v0.1.5', 'v1.0.0', 'v12.34.567']) {
        expect(plan(push(tag))).toEqual({ tag, version: tag.slice(1) });
    }
});

test('reject prereleases, malformed tags, branches, and manual runs before stamping', () => {
    for (const tag of ['v0.1.5-rc.16', 'v1.2.3-beta', 'v1.2.3+build', 'v1.2', '1.2.3',
        'v01.2.3', 'v1.02.3', 'v1.2.03', 'v1x2x3', 'v1.2.3.4']) {
        expect(() => plan(push(tag))).toThrow('stable tag');
    }
    const event = push('v1.2.3');
    expect(() => plan({ ...event, REF: 'refs/heads/v1.2.3' })).toThrow('stable tag');
    expect(() => plan({ ...event, EVENT: 'workflow_dispatch' })).toThrow('stable tag');
    expect(() => plan({ ...event, REF_NAME: 'v1.2.4' })).toThrow('stable tag');
});
