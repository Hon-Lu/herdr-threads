# Install only into an explicitly selected Herdr App profile. Existing CLI
# agents, the default layout, Claude settings and account files are untouched.
[CmdletBinding(DefaultParameterSetName = 'Reuse')]
param(
    [Parameter(Mandatory)][string]$AppHome,
    [Parameter(Mandatory, ParameterSetName = 'Reuse')][string]$SdkRoot,
    [Parameter(Mandatory, ParameterSetName = 'Install')][switch]$InstallDependencies,
    [Parameter(Mandatory, ParameterSetName = 'Check')][switch]$Check,
    [Parameter(ParameterSetName = 'Reuse')]
    [Parameter(ParameterSetName = 'Install')][string]$Claude
)
$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$homePath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($AppHome)
$arguments = @((Join-Path $PSScriptRoot 'setup-sdk.mjs'), '--app-home', $homePath)
if ($Check) {
    $arguments += '--check'
} else {
    if (!$Claude) { $Claude = (Get-Command claude.exe -CommandType Application | Select-Object -First 1).Source }
    if ($InstallDependencies) {
        # Every upgrade gets a fresh dependency directory. Never modify modules
        # in use by an open worker or run npm from the untrusted project folder.
        $npm = (Get-Command npm.cmd -CommandType Application | Select-Object -First 1).Source
        $SdkRoot = Join-Path $homePath ('data\timeline-terminal-chat\runtime\deps\' + [guid]::NewGuid().ToString())
        [void][IO.Directory]::CreateDirectory($SdkRoot)
        [IO.File]::WriteAllText((Join-Path $SdkRoot 'package.json'), '{"private":true}')
        Push-Location -LiteralPath $SdkRoot
        try {
            & $npm install --ignore-scripts --save-exact --no-audit --no-fund '@anthropic-ai/claude-agent-sdk@0.3.330' 'zod@4.6.7'
            if ($LASTEXITCODE -ne 0) { throw 'Could not install SDK dependencies.' }
        } finally {
            Pop-Location
        }
    }
    $arguments += @('--sdk-root', (Resolve-Path -LiteralPath $SdkRoot).ProviderPath,
                   '--claude', (Resolve-Path -LiteralPath $Claude).ProviderPath)
}
& $node @arguments
if ($LASTEXITCODE -ne 0) { throw 'Timeline SDK runtime verification failed.' }
