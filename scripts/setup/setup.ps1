# Forward arguments to the shared desktop-only developer setup.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '../..')
if (Get-Command py -ErrorAction SilentlyContinue) { & py -3 setup/desktop/setup_dev.py @args }
elseif (Get-Command python -ErrorAction SilentlyContinue) { & python setup/desktop/setup_dev.py @args }
else { throw 'Install Python 3 to run the developer setup helper.' }
exit $LASTEXITCODE
