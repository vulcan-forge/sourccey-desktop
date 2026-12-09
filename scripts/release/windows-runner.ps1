# Run in the interactive Windows account that can use the SafeNet token.
# Register the official Actions runner first using the repository Settings > Actions > Runners instructions.
# Keep this signing runner restricted to reviewed release tags; never assign it PR workflows.
$ErrorActionPreference = 'Stop'
foreach ($tool in @('git', 'node', 'bun', 'cargo', 'uv', 'signtool')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Missing $tool. Install build prerequisites and reopen this shell." }
}
if (-not (Get-Command bash -ErrorAction SilentlyContinue)) { throw 'Git Bash must be available to the runner.' }
if (-not (Test-Path '.\config.cmd')) { throw 'Run this script inside an extracted official GitHub Actions Windows x64 runner directory.' }
$certificate = Get-ChildItem Cert:\CurrentUser\My, Cert:\LocalMachine\My -ErrorAction SilentlyContinue |
    Where-Object { $_.Thumbprint -eq '41EFFF5C45CBB897FDB8B774AB55C578E6A39CF9' } | Select-Object -First 1
if (-not $certificate -or -not $certificate.HasPrivateKey -or $certificate.NotAfter -le (Get-Date)) {
    throw 'Connect/unlock the SafeNet token with the existing unexpired Vulcan EV certificate.'
}
Write-Host 'Prerequisites passed. Configure this runner with label sourccey-signing and the temporary token from GitHub.'
Write-Host '.\config.cmd --url https://github.com/vulcan-forge/sourccey-desktop --labels sourccey-signing'
Write-Host 'Run .\run.cmd interactively under this account so SafeNet PIN prompts are visible.'
Write-Host 'Do not run as LocalSystem: it may not have access to your certificate or token session.'
