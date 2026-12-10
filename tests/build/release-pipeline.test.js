const { test, expect } = require('bun:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const { fingerprint, digest, matches } = require('../../scripts/build/prepare-frontend');
const { assemble, collect } = require('../../scripts/release/artifacts');
const { stamp } = require('../../scripts/release/version');
function fixture(run) { const root = fs.mkdtempSync(join(tmpdir(), 'sourccey-release-test-')); try { run(root); } finally { fs.rmSync(root, { recursive:true, force:true }); } }
test('export cache invalidates changed source, public configuration and output corruption', () => fixture(root => {
    fs.mkdirSync(join(root, 'src')); fs.mkdirSync(join(root, 'out')); fs.mkdirSync(join(root, '.local/build'), {recursive:true});
    fs.writeFileSync(join(root, 'src/page.tsx'), 'hello'); fs.writeFileSync(join(root, 'out/index.html'), 'export');
    const input = fingerprint(root);
    fs.writeFileSync(join(root, '.local/build/frontend.json'), JSON.stringify({input,output:digest(root,['out'])}));
    expect(matches(root)).toBe(true);
    expect(fingerprint(root, {NEXT_PUBLIC_TEST:'different'})).not.toBe(input);
    fs.writeFileSync(join(root, 'out/index.html'), 'corrupt'); expect(matches(root)).toBe(false);
    fs.writeFileSync(join(root, 'out/index.html'), 'export');
    fs.writeFileSync(join(root, 'src/page.tsx'), 'changed'); expect(matches(root)).toBe(false);
}));
test('version stamps all native manifests and rejects invalid tags', () => fixture(root => {
    fs.mkdirSync(join(root, 'src-tauri'));
    for (const file of ['package.json','src-tauri/tauri.conf.json']) fs.writeFileSync(join(root,file),'{}');
    fs.writeFileSync(join(root,'src-tauri/Cargo.toml'),'[package]\nname = "VulcanStudio"\nversion = "0.1.4"\n');
    fs.writeFileSync(join(root,'src-tauri/Cargo.lock'),'[[package]]\nname = "VulcanStudio"\nversion = "0.1.4"\n');
    expect(stamp('v0.2.0-rc.1',root)).toBe('0.2.0-rc.1');
    expect(fs.readFileSync(join(root,'src-tauri/Cargo.lock'),'utf8')).toContain('version = "0.2.0-rc.1"');
    expect(() => stamp('v01.2.3',root)).toThrow(); expect(() => stamp('v1.2.3-01',root)).toThrow();
}));
test('feed requires all platforms, checksums and verified signatures', () => fixture(root => {
    const input=join(root,'input'), output=join(root,'output'); fs.mkdirSync(input);
    const platforms=['windows-x86_64','darwin-x86_64','darwin-aarch64','linux-x86_64'];
    for (const platform of platforms) {
        const directory=join(input,platform); fs.mkdirSync(directory);
        const name=platform + (platform.startsWith('windows') ? '-setup.exe' : platform.startsWith('darwin') ? '.app.tar.gz' : '.AppImage'), signature='signature-'+platform, hashes={};
        for (const [file, data] of [[name,'artifact'],[name+'.sig',signature]]) {
            fs.writeFileSync(join(directory,file),data); hashes[file]=createHash('sha256').update(data).digest('hex');
        }
        let linuxDeb;
        if(platform.startsWith('darwin')) {
            const dmg = platform + '.dmg';
            fs.writeFileSync(join(directory,dmg),'disk image'); hashes[dmg]=createHash('sha256').update('disk image').digest('hex');
        }
        if(platform.startsWith('linux-')) {
            const updater='linux.deb', signature='deb-signature';
            for(const [file,data] of [[updater,'deb'],[updater+'.sig',signature]]) {fs.writeFileSync(join(directory,file),data);hashes[file]=createHash('sha256').update(data).digest('hex');}
            linuxDeb={updater,signature};
        }
        fs.writeFileSync(join(directory,'release.json'),JSON.stringify({version:'1.2.3',platform,updater:name,signature,linuxDeb,hashes}));
    }
    let verified=0;
    assemble(input,output,'1.2.3','vulcan-forge/sourccey-desktop',() => verified++);
    expect(verified).toBe(5);
    const before = process.env.SOURCE_DATE_EPOCH;
    process.env.SOURCE_DATE_EPOCH = '1730000000';
    try {
        const storage = require('../../scripts/release/storage.json');
        assemble(input,output,'1.2.3','vulcan-forge/sourccey-desktop',()=>{},storage.base_url);
        const feed = fs.readFileSync(join(output,'latest.json'),'utf8');
        expect(JSON.parse(feed).platforms['windows-x86_64'].url).toStartWith(storage.base_url + 'v1.2.3/');
        assemble(input,output,'1.2.3','vulcan-forge/sourccey-desktop',()=>{},storage.base_url);
        expect(fs.readFileSync(join(output,'latest.json'),'utf8')).toBe(feed);
    } finally {
        if(before === undefined) delete process.env.SOURCE_DATE_EPOCH;
        else process.env.SOURCE_DATE_EPOCH = before;
    }

    expect(Object.keys(JSON.parse(fs.readFileSync(join(output,'latest.json'))).platforms)).toHaveLength(6);
    expect(() => assemble(input,output,'1.2.3','vulcan-forge/sourccey-desktop',() => {throw Error('wrong signing key');})).toThrow('wrong signing key');
    const downloads=JSON.parse(fs.readFileSync(join(output,'downloads.json')));
    expect(Object.keys(downloads.downloads)).toHaveLength(5);
    expect(downloads.downloads['darwin-aarch64'].url).toEndWith('.dmg');
    expect(downloads.downloads['windows-x86_64'].latestUrl).toEndWith('/latest/Sourccey-windows-x64.exe');
    fs.writeFileSync(join(input,platforms[0],platforms[0]+'-setup.exe'),'corrupted');
    expect(() => assemble(input,output,'1.2.3','vulcan-forge/sourccey-desktop',()=>{})).toThrow('Checksum mismatch');
    fs.rmSync(join(input,platforms[0]),{recursive:true});
    expect(() => assemble(input,output,'1.2.3','vulcan-forge/sourccey-desktop',()=>{})).toThrow('Missing platforms');
}));

test('Linux collection retains independent signed Debian and AppImage updates', () => fixture(root => {
    const bundle=join(root,'src-tauri/target/release/bundle');fs.mkdirSync(bundle,{recursive:true});
    fs.writeFileSync(join(root,'src-tauri/tauri.conf.json'),JSON.stringify({version:'1.2.3'}));
    for(const suffix of ['.AppImage','.deb'])for(const extra of ['', '.sig'])fs.writeFileSync(join(bundle,'VulcanStudio_1.2.3_amd64'+suffix+extra),'fixture');
    const directory=collect(root,'linux','x64');
    const report=JSON.parse(fs.readFileSync(join(directory,'release.json')));
    expect(report.updater).toEndWith('.AppImage');expect(report.linuxDeb.updater).toEndWith('.deb');
}));
