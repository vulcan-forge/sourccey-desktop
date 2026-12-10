const { test, expect } = require('bun:test');
const { nextTag, plan } = require('../../scripts/release/plan');
const manual = {EVENT:'workflow_dispatch',MODE:'publish',REF:'refs/heads/main',PLATFORM:'all'};
test('one-click release increments the highest stable version, ignoring candidates', () => {
    expect(nextTag(['v0.1.9','v0.1.10','v1.0.0-rc.1'], '0.1.4')).toBe('v0.1.11');
    expect(plan(manual,['v0.1.10'],'0.1.4')).toEqual({publish:true,tag:'v0.1.11',version:'0.1.11'});
    expect(nextTag([], '0.2.0')).toBe('v0.2.1');
});
test('publication requires main, all platforms, and an unused tag', () => {
    expect(() => plan({...manual,REF:'refs/heads/feature'},[],'0.1.4')).toThrow('main');
    expect(() => plan({...manual,PLATFORM:'windows'},[],'0.1.4')).toThrow('all platforms');
    expect(() => plan({...manual,RELEASE_TAG:'v0.1.5'},['v0.1.5'],'0.1.4')).toThrow('already exists');
    expect(plan({...manual,RELEASE_TAG:'v0.2.0-rc.1'},[],'0.1.4').tag).toBe('v0.2.0-rc.1');
    expect(plan({...manual,MODE:'validate',PLATFORM:'windows'},[],'0.1.4').publish).toBe(false);
    expect(plan({EVENT:'push',REF_NAME:'v0.2.0'},['v0.2.0'],'0.1.4').tag).toBe('v0.2.0');
});
