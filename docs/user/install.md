# Install PeerNotes

Use a normal terminal. Windows and Linux builds support x86_64. macOS builds
support Apple Silicon and Intel. Run the same command again to upgrade.
Your notes stay in place.

## One command

Windows, in PowerShell 5.1 or later:

```powershell
irm https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.ps1 | iex
```

Linux:

```sh
curl -fsSL https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.sh | bash
```

macOS:

```sh
curl -fsSL https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.sh | bash
```

Android: download `PeerNotes-<version>.apk` from the newest release that has one on the [releases page](https://github.com/Hemant5harma/PeerNotes/releases)
and open it on your device. Allow installation from that source if Android asks.

## What the scripts do

The scripts follow the latest release link to find the version. If that fails,
they use the default version written in the script. They download the app and `SHA256SUMS` from the same release.
They check SHA-256 before installing. A wrong hash or a missing entry stops the
install and deletes the download. A checksum checks file integrity; you still
need to trust the release and the script you run.

- Windows runs the NSIS installer silently with `/S`. It installs for your user
  without admin rights. It adds Start-menu and desktop shortcuts.
- Debian and Ubuntu use `apt-get install` with the deb package. Arch and its
  derivatives use `pacman -U`. These methods need root or sudo.
- Other Linux distributions use the AppImage without sudo. The script extracts
  it into `~/.local/share/peernotes/app`, adds `~/.local/bin/peernotes`, a desktop
  entry and an icon. It does not need FUSE. Add `~/.local/bin` to your PATH if needed.
- macOS extracts the zip with `ditto`, replaces `~/Applications/PeerNotes.app`,
  clears quarantine and applies an ad-hoc signature. Open it from that folder.

macOS builds have no Developer ID signature or Apple notarisation. The ad-hoc
signature lets the app run on Apple Silicon. Managed Macs may still block it.
macOS release builds and real installs need verification on a Mac.

## Read the script first

These commands run downloaded code. You can download, inspect and then run it.

Linux or macOS:

```sh
curl -fsSL https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.sh -o install.sh
less install.sh
bash install.sh
```

Windows:

```powershell
Invoke-WebRequest https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.ps1 -OutFile install.ps1 -UseBasicParsing
Get-Content .\install.ps1
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

## Versions, local files and dry runs

Linux and macOS accept `--version`, `--from`, `--method`, `--yes`,
`--dry-run` and `--uninstall`. `--from` can be an asset file, a directory of
assets or a release base URL. `--method` accepts `deb`, `pacman`, `appimage` or
`mac`; the default is automatic. A dry run downloads into a temporary directory
if needed, verifies the asset, prints the plan and removes its temporary files.
It does not install the app.

```sh
bash install.sh --version 0.2.5 --dry-run
bash install.sh --version 0.2.5 --from ./release
bash install.sh --method appimage
```

PowerShell reads settings from environment variables:

```powershell
$env:PEERNOTES_VERSION = '0.2.5'
$env:PEERNOTES_FROM = 'C:\Downloads\PeerNotes-0.2.5-x64.exe'
$env:PEERNOTES_DRY_RUN = '1'
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

Remove `PEERNOTES_DRY_RUN` to install. `PEERNOTES_FROM` also accepts an asset
directory or a release base URL. Both scripts accept `PEERNOTES_VERSION` and
`PEERNOTES_RELEASE_URL`. The default base URL is
`https://github.com/Hemant5harma/PeerNotes/releases/download/desktop-v<version>`, or
`v<version>` for a release of every app.

Put `SHA256SUMS` beside local assets. Without it, the script warns and stops.
Only use `--yes` on Linux/macOS or `PEERNOTES_YES=1` on Windows if you trust that
unverified local file. These settings never bypass a wrong hash or a missing
entry in an existing manifest. URL downloads always need a matching checksum.

## Manual download

Open [GitHub Releases](https://github.com/Hemant5harma/PeerNotes/releases) and
download the asset for your platform and its `SHA256SUMS`. Names use these
patterns. Replace `${version}` with the release version, without `v`.

| Platform        | Asset name                             |
| --------------- | -------------------------------------- |
| Windows x64     | `PeerNotes-${version}-x64.exe`         |
| Linux AppImage  | `PeerNotes-${version}-x86_64.AppImage` |
| Debian / Ubuntu | `peernotes_${version}_amd64.deb`       |
| Arch            | `peernotes-${version}-x86_64.pacman`   |
| macOS           | `PeerNotes-${version}-mac-${arch}.zip` |

For macOS, `${arch}` is `arm64` or `x64`. For example,
`PeerNotes-0.2.5-mac-arm64.zip` is for Apple Silicon and
`PeerNotes-0.2.5-mac-x64.zip` is for Intel.

Download and inspect the installer script as above. Run it with `--from` or
`PEERNOTES_FROM` pointing at the downloaded asset to verify and install it.
For direct manual verification, compare `sha256sum <file>` on Linux,
`shasum -a 256 <file>` on macOS or `Get-FileHash <file> -Algorithm SHA256` on
Windows with the exact filename's entry in `SHA256SUMS`. Stop if it differs.
After verification, Windows users can open the exe and Linux users can use
their package manager or run the AppImage. Use the script for the macOS
quarantine and ad-hoc signing steps.

## Uninstall

Linux or macOS, using the inspected script:

```sh
bash install.sh --uninstall
```

Linux removes the installed package, or the extracted AppImage, wrapper,
desktop entry and icon. macOS removes only `~/Applications/PeerNotes.app`.
Notes stay in `~/.config/PeerNotes` on Linux and
`~/Library/Application Support/PeerNotes` on macOS.

Windows: use **Settings > Apps > PeerNotes > Uninstall**, or:

```powershell
$env:PEERNOTES_UNINSTALL = '1'
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

This runs the per-user uninstaller silently. Notes stay in `%APPDATA%\PeerNotes`.
The scripts print the data path after uninstalling. Close PeerNotes before
upgrading or uninstalling.
