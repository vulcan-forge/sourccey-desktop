const fs = require('node:fs');
const path = require('node:path');
function stamp(tag, root = process.cwd()) {
    if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/.test(tag)) throw new Error('Use a SemVer tag such as v0.1.5 or v0.1.5-rc.1');
    const version = tag.slice(1);
    for (const name of ['package.json', 'src-tauri/tauri.conf.json']) {
        const file = path.join(root, name), data = JSON.parse(fs.readFileSync(file));
        data.version = version; fs.writeFileSync(file, JSON.stringify(data, null, 4) + '\n');
    }
    for (const name of ['src-tauri/Cargo.toml', 'src-tauri/Cargo.lock']) {
        const file = path.join(root, name), text = fs.readFileSync(file, 'utf8');
        const pattern = name.endsWith('.toml') ? /(^\[package\][\s\S]*?\nversion = ")[^"]+("\n)/ : /(\[\[package\]\]\nname = "VulcanStudio"\nversion = ")[^"]+("\n)/;
        if (!pattern.test(text)) throw new Error(`Cannot find application version in ${name}`);
        fs.writeFileSync(file, text.replace(pattern, (_, a, b) => a + version + b));
    }
    return version;
}
if (require.main === module) { try { console.log(stamp(process.argv[2])); } catch (e) { console.error(e.message); process.exitCode = 1; } }
module.exports = { stamp };
