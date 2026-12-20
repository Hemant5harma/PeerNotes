# PeerNotes desktop installer for Windows (Windows PowerShell 5.1 compatible).
#
# Run from the website (settings come from environment variables so this also
# works under iex, where a param() block would break):
#   irm https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.ps1 | iex
# Or download and run:
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1
#
# Environment variables:
#   PEERNOTES_VERSION        Pin a version (default: latest release, else 0.1.0).
#   PEERNOTES_RELEASE_URL    Base URL for release assets.
#   PEERNOTES_FROM           A local .exe, asset directory, or release base URL.
#   PEERNOTES_UNINSTALL=1    Uninstall PeerNotes (never touches user data).
#   PEERNOTES_YES=1          Allow a local file with no SHA256SUMS beside it.
#   PEERNOTES_DRY_RUN=1      Verify and print the plan without installing.

function Install-PeerNotesDesktop {
    $ErrorActionPreference = 'Stop'
    # Makes Invoke-WebRequest dramatically faster on PowerShell 5.1.
    $ProgressPreference = 'SilentlyContinue'

    function Info([string]$Message) { Write-Host $Message }
    function Warn([string]$Message) { Write-Host "WARNING: $Message" -ForegroundColor Yellow }

    function Resolve-LatestVersion {
        # Invoke-WebRequest -MaximumRedirection 0 is unreliable on 5.1; use
        # HttpWebRequest and read where the redirect landed.
        $latestUrl = 'https://github.com/Hemant5harma/PeerNotes/releases/latest'
        try {
            $request = [System.Net.HttpWebRequest][System.Net.WebRequest]::Create($latestUrl)
            $request.AllowAutoRedirect = $true
            $request.Method = 'HEAD'
            $request.Timeout = 15000
            $request.ReadWriteTimeout = 15000
            $response = $request.GetResponse()
            try {
                $finalUrl = [string]$response.ResponseUri.AbsoluteUri
            } finally {
                $response.Close()
            }
            if ($finalUrl -match '/tag/(?:desktop-)?v([0-9]+\.[0-9]+\.[0-9]+)/?$') {
                return $Matches[1]
            }
        } catch {
        }
        Info 'Note: could not resolve the latest release; continuing with the default version 0.1.0.'
        return '0.1.0'
    }

    if (-not [Environment]::Is64BitOperatingSystem) {
        throw 'PeerNotes desktop builds are 64-bit only; this version of Windows is 32-bit. Nothing was installed.'
    }

    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {
        # .NET too old to know Tls12; downloads below will fail with a clear error.
    }

    if ($env:PEERNOTES_UNINSTALL -eq '1') {
        $uninstallExe = Join-Path $env:LOCALAPPDATA 'Programs\PeerNotes\Uninstall PeerNotes.exe'
        if ($env:PEERNOTES_DRY_RUN -eq '1') {
            Info "Dry run: would run $uninstallExe /S /currentuser; notes and data would be kept."
            return
        }
        if (Test-Path -LiteralPath $uninstallExe -PathType Leaf) {
            Info 'Running the PeerNotes uninstaller (per-user, silent)...'
            $uninstaller = Start-Process -FilePath $uninstallExe -ArgumentList '/S', '/currentuser' -WindowStyle Hidden -Wait -PassThru
            if ($uninstaller.ExitCode -ne 0) {
                throw "The uninstaller exited with code $($uninstaller.ExitCode)."
            }
            Info 'PeerNotes uninstalled.'
        } else {
            Info "PeerNotes is not installed for this user (no uninstaller at $uninstallExe); nothing to do."
        }
        Info "Your notes and data (kept under $env:APPDATA\PeerNotes) were NOT touched."
        return
    }

    $version = $env:PEERNOTES_VERSION
    if ($version) {
        $version = $version.Trim()
    } elseif ($env:PEERNOTES_FROM -or $env:PEERNOTES_RELEASE_URL) {
        $version = '0.1.0'
    } else {
        $version = Resolve-LatestVersion
    }

    $releaseUrl = $env:PEERNOTES_RELEASE_URL
    if (-not $releaseUrl) {
        # Derived default, like scripts/install.sh.
        $releaseUrl = "https://github.com/Hemant5harma/PeerNotes/releases/download/v$version"
        if (-not $env:PEERNOTES_FROM) {
            # Desktop-only releases have their own tag.
            $desktopUrl = "https://github.com/Hemant5harma/PeerNotes/releases/download/desktop-v$version"
            try {
                Invoke-WebRequest -Uri "$desktopUrl/SHA256SUMS" -Method Head -TimeoutSec 20 -UseBasicParsing | Out-Null
                $releaseUrl = $desktopUrl
            } catch {
            }
        }
    }

    Info "Installing PeerNotes $version (per-user install, no admin rights needed)..."

    $assetName = "PeerNotes-${version}-x64.exe"
    $source = $env:PEERNOTES_FROM
    $remote = (-not $source) -or ($source -match '^https?://')
    $workTmp = $null
    $setupExe = $null
    $sums = $null
    try {
        if ($remote) {
            $base = $releaseUrl.TrimEnd('/')
            if ($source) { $base = $source.TrimEnd('/') }
            $workTmp = Join-Path ([IO.Path]::GetTempPath()) ("peernotes-" + [guid]::NewGuid().ToString('N'))
            New-Item -ItemType Directory -Path $workTmp | Out-Null
            $setupExe = Join-Path $workTmp $assetName
            $sums = Join-Path $workTmp 'SHA256SUMS'
            Info "Downloading $base/$assetName ..."
            Invoke-WebRequest -Uri "$base/$assetName" -OutFile $setupExe -UseBasicParsing
            try {
                Invoke-WebRequest -Uri "$base/SHA256SUMS" -OutFile $sums -UseBasicParsing
            } catch {
                # A failed or partial checksum download must never authorize install.
                Remove-Item -LiteralPath $sums -Force -ErrorAction SilentlyContinue
                Warn 'Could not download SHA256SUMS.'
            }
        } else {
            $setupExe = $source
            if (Test-Path -LiteralPath $source -PathType Container) {
                $setupExe = Join-Path $source $assetName
            }
            if (-not (Test-Path -LiteralPath $setupExe -PathType Leaf)) {
                throw "PEERNOTES_FROM installer was not found: $setupExe"
            }
            $setupExe = (Get-Item -LiteralPath $setupExe).FullName
            $sums = Join-Path (Split-Path -Parent $setupExe) 'SHA256SUMS'
            Info "Using local installer: $setupExe"
        }

        $name = [IO.Path]::GetFileName($setupExe)
        $actual = (Get-FileHash -LiteralPath $setupExe -Algorithm SHA256).Hash.ToLowerInvariant()
        $expected = 'missing'
        $checksum = 'missing'
        if (Test-Path -LiteralPath $sums -PathType Leaf) {
            $entries = @(Get-Content -LiteralPath $sums | Where-Object {
                $_ -cmatch ('^[0-9a-fA-F]{64}  ' + [regex]::Escape($name) + '$')
            })
            if ($entries.Count -eq 1) {
                $expected = $entries[0].Substring(0, 64).ToLowerInvariant()
                if ($expected -eq $actual) { $checksum = 'ok' } else { $checksum = 'mismatch' }
            }
        } elseif (-not $remote) {
            $checksum = 'unverified'
            Warn 'No SHA256SUMS beside the local installer; it is unverified. Set PEERNOTES_YES=1 to continue.'
        }
        if ($env:PEERNOTES_DRY_RUN -eq '1') {
            Write-Output 'method=nsis'
            Write-Output "asset=$name"
            Write-Output "checksum=$checksum"
        }
        if ($checksum -eq 'mismatch' -or $checksum -eq 'missing') {
            throw "Checksum ${checksum}: expected=$expected actual=$actual. Nothing was installed."
        }
        if ($checksum -eq 'unverified' -and $env:PEERNOTES_YES -ne '1') {
            throw 'Unverified local installers require PEERNOTES_YES=1. Nothing was installed.'
        }
        if ($env:PEERNOTES_DRY_RUN -eq '1') { return }

        # /currentuser is required: without it the NSIS assisted installer may
        # choose an all-users install under Program Files (seen in testing).
        $process = Start-Process -FilePath $setupExe -ArgumentList '/S', '/currentuser' -WindowStyle Hidden -Wait -PassThru
        if ($process.ExitCode -ne 0) {
            throw "The PeerNotes installer exited with code $($process.ExitCode)."
        }
    } finally {
        if ($workTmp) {
            # Only these two downloaded files and their empty temp directory.
            Remove-Item -LiteralPath $setupExe -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $sums -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $workTmp -Force -ErrorAction SilentlyContinue
        }
    }

    $installExe = Join-Path $env:LOCALAPPDATA 'Programs\PeerNotes\PeerNotes.exe'
    Info ''
    if (Test-Path -LiteralPath $installExe -PathType Leaf) {
        Info "PeerNotes $version installed."
        Info "Installed to: $installExe"
    } else {
        throw "The installer exited successfully, but $installExe was not found. Check Windows Settings > Apps for where PeerNotes was installed."
    }
    Info 'PeerNotes is in your Start menu; it keeps syncing from the tray when you close the window.'
    Info 'Uninstall from Windows Settings > Apps, or set PEERNOTES_UNINSTALL=1 and run this script again.'
}

Install-PeerNotesDesktop
