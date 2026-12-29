$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$totalStopwatch = [System.Diagnostics.Stopwatch]::StartNew()

function Invoke-Step {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Title,

        [Parameter(Mandatory = $true)]
        [scriptblock]$Action
    )

    Write-Host ""
    Write-Host "==> $Title" -ForegroundColor Cyan
    $sw = [System.Diagnostics.Stopwatch]::StartNew()

    $global:LASTEXITCODE = 0
    & $Action
    if ($LASTEXITCODE -ne 0) {
        $sw.Stop()
        Write-Host "FAIL: $Title (exit code $LASTEXITCODE, $([math]::Round($sw.Elapsed.TotalSeconds, 2))s)" -ForegroundColor Red
        exit $LASTEXITCODE
    }

    $sw.Stop()
    Write-Host "PASS: $Title ($([math]::Round($sw.Elapsed.TotalSeconds, 2))s)" -ForegroundColor Green
}

Push-Location $repoRoot
try {
    Invoke-Step "[1/3] Frontend TypeScript + Vite build" {
        bun run build
    }

    Invoke-Step "[2/3] Rust Clippy (src-tauri --lib)" {
        cargo clippy --manifest-path src-tauri/Cargo.toml --lib -- -D warnings
    }

    Invoke-Step "[3/3] Rust unit tests (src-tauri --lib)" {
        cargo test --manifest-path src-tauri/Cargo.toml --lib
    }

    $totalStopwatch.Stop()
    Write-Host ""
    Write-Host "All checks passed in $([math]::Round($totalStopwatch.Elapsed.TotalSeconds, 2))s." -ForegroundColor Green
}
finally {
    Pop-Location
}
