const { spawnSync } = require('child_process');
const result = spawnSync('uv', ['run', '--with', 'pytest', '--with', 'pyzmq>=26,<28', '--with', 'protobuf>=6.31,<7', 'pytest', '-q', 'tests/robot_bridge', ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
