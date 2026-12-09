#!/usr/bin/env bash
# One desktop setup implementation on every platform. Robotics packages are opt-in.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
if command -v python3 >/dev/null 2>&1; then
    exec python3 setup/desktop/setup_dev.py "$@"
elif command -v python >/dev/null 2>&1; then
    exec python setup/desktop/setup_dev.py "$@"
else
    echo 'Install Python 3 to run the developer setup helper.' >&2
    exit 1
fi
