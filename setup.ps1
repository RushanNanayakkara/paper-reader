<#
  Paper Reader setup (Windows).
  Creates .venv with a compatible Python, installs the packages, and downloads the
  voice model and PDF.js, checking each download against a SHA-256 checksum.
  Safe to re-run: anything already in place is kept.

  Usage:  powershell -ExecutionPolicy Bypass -File setup.ps1
#>
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # Invoke-WebRequest is much faster without the progress bar
Set-Location $PSScriptRoot

$Downloads = @(
  @{ Path = "models/kokoro-v1.0.onnx"; Size = "310 MB"
     Url  = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx"
     Sha256 = "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5" },
  @{ Path = "models/voices-v1.0.bin"; Size = "27 MB"
     Url  = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin"
     Sha256 = "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d" },
  @{ Path = "static/pdfjs/pdf.min.mjs"; Size = "0.3 MB"
     Url  = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs"
     Sha256 = "27fc2a057a00f92a4334ad06e17dbd7259912954e9fb7f76400bcca5fd190a9c" },
  @{ Path = "static/pdfjs/pdf.worker.min.mjs"; Size = "1.3 MB"
     Url  = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs"
     Sha256 = "1baa1844c89c80a5b2797c916e75ab29254be46d8e9cb53cb6364d7aad84be36" }
)

function Write-Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }

function Get-PythonVersion([string[]]$cmd) {
  try {
    $exe = $cmd[0]; $rest = @($cmd | Select-Object -Skip 1)
    $v = & $exe @rest -c "import sys; print('%d.%d' % sys.version_info[:2])" 2>$null
    if ($LASTEXITCODE -eq 0) { return "$v".Trim() }
  } catch {}
  return $null
}

# 1. Python 3.10-3.12 (the speech stack doesn't support newer versions yet)
Write-Step "Looking for Python 3.10-3.12"
$venvPy = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
if (Test-Path $venvPy) {
  Write-Host "Using existing .venv (Python $(Get-PythonVersion @($venvPy)))"
} else {
  $candidates = @(
    @("py", "-V:3.12"), @("py", "-3.12"), @("python3.12"),
    @("py", "-V:3.11"), @("py", "-3.11"), @("python3.11"),
    @("py", "-V:3.10"), @("py", "-3.10"), @("python3.10"),
    @("python")
  )
  $python = $null
  foreach ($c in $candidates) {
    $v = Get-PythonVersion $c
    if ($v -and ([version]$v -ge [version]"3.10") -and ([version]$v -le [version]"3.12")) { $python = $c; break }
  }
  if (-not $python) {
    Write-Host "No Python 3.10-3.12 found. Install Python 3.12, for example with:" -ForegroundColor Yellow
    Write-Host "    winget install Python.Python.3.12" -ForegroundColor Yellow
    Write-Host "  or, with the Python install manager:  py install 3.12" -ForegroundColor Yellow
    exit 1
  }
  Write-Host "Found: $($python -join ' ') (Python $(Get-PythonVersion $python))"
  Write-Step "Creating .venv"
  $exe = $python[0]; $rest = @($python | Select-Object -Skip 1)
  & $exe @rest -m venv .venv
  if ($LASTEXITCODE -ne 0) { throw "Couldn't create the virtual environment." }
}

# 2. Packages
Write-Step "Installing Python packages"
& $venvPy -m pip install --quiet --disable-pip-version-check -r requirements.txt
if ($LASTEXITCODE -ne 0) { throw "pip install failed." }

# 3. Model + PDF.js
Write-Step "Downloading the voice model and PDF.js (skipped if already present)"
foreach ($d in $Downloads) {
  $dest = Join-Path $PSScriptRoot $d.Path
  if ((Test-Path $dest) -and (Get-FileHash $dest -Algorithm SHA256).Hash.ToLower() -eq $d.Sha256) {
    Write-Host "  ok        $($d.Path)"
    continue
  }
  New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
  Write-Host "  download  $($d.Path) ($($d.Size))..."
  $tmp = "$dest.part"
  Invoke-WebRequest -Uri $d.Url -OutFile $tmp -UseBasicParsing
  $hash = (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower()
  if ($hash -ne $d.Sha256) {
    Remove-Item $tmp -Force
    throw "Checksum mismatch for $($d.Path) - the download is corrupt or has changed. Nothing was installed for this file."
  }
  Move-Item -Force $tmp $dest
  Write-Host "  ok        $($d.Path)"
}

# 4. Done
$mcp = Join-Path $PSScriptRoot "mcp_server.py"
Write-Step "Done"
Write-Host "Start Paper Reader:   double-click run.bat   (or: .\.venv\Scripts\python.exe server.py)"
Write-Host ""
Write-Host "Optional - let AI agents open documents in it (Claude Code):"
Write-Host "  claude mcp add paper-reader --scope user -- `"$venvPy`" `"$mcp`""
