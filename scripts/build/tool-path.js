const { existsSync } = require('node:fs');
const { homedir } = require('node:os');
const { delimiter, join } = require('node:path');
function toolPath(environment = process.env) {
    const paths = (environment.PATH || '').split(delimiter);
    for (const relative of ['.cargo/bin','.bun/bin','.local/bin']) {
        const path=join(homedir(),relative);
        if(existsSync(path) && !paths.includes(path)) paths.push(path);
    }
    return paths.join(delimiter);
}
module.exports={toolPath};
