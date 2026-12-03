# Linux & Omarchy — install, run, verify

For the one-command installer, checksum verification and uninstall instructions,
see the [install guide](install.md). It selects deb, pacman or a per-user AppImage.

Linux x64 is a first-class PeerNotes target. **Omarchy — Arch + Hyprland + Wayland + Waybar — is the primary test
target.** Related config: `apps/desktop/electron-builder.yml` (`linux:`
section) and the AUR template `packaging/aur/PKGBUILD`.

## Install

### Omarchy / Arch — AUR helper (recommended)

The AUR package installs into `/opt/PeerNotes` and puts `peernotes` and
`peernotes-mcp` on `PATH` via `/usr/bin` symlinks:

```sh
yay -S peernotes-bin
```

### Omarchy / Arch — `.pacman` artifact

```sh
sudo pacman -U ./peernotes-0.1.0-x86_64.pacman
```

This installs the app under `/opt/PeerNotes` and registers the desktop entry
(`/usr/share/applications/peernotes.desktop`), but puts nothing on `PATH`. For
the CLI commands below, add one symlink:

```sh
sudo ln -s /opt/PeerNotes/peernotes /usr/local/bin/peernotes
```

### Any distro — AppImage

```sh
chmod +x PeerNotes-0.1.0-x86_64.AppImage
./PeerNotes-0.1.0-x86_64.AppImage
```

The bundled desktop entry runs `AppRun --no-sandbox --ozone-platform-hint=auto
%U` (the SUID sandbox cannot work inside the FUSE squashfs mount).

### Debian/Ubuntu — deb

```sh
sudo apt install ./peernotes_0.1.0_amd64.deb
```

## Wayland

The packaged desktop entry ships
`Exec=/opt/PeerNotes/peernotes --ozone-platform-hint=auto %U`, so under
Hyprland/Wayland the app runs native Wayland (X11 sessions fall back to
XWayland); HiDPI fractional scaling is supported. When launching the binary
directly from a terminal, pass the flag yourself:

```sh
peernotes --ozone-platform-hint=auto
```

## Tray (Waybar)

PeerNotes registers a StatusNotifierItem (SNI) tray icon; Waybar's `tray`
module displays it.

- Check your Waybar config includes the `tray` module (Omarchy ships it
  enabled by default).
- The icon menu offers **New quick note / Show / Quit**.

Closing the window hides PeerNotes to the tray and the process keeps syncing
in the background — quit only from the tray menu. If your desktop has no tray
host, closing the window still hides PeerNotes; start it again from the app
launcher to bring the window back.

## Autostart

The Settings "start at login" toggle on Linux writes the XDG autostart file
**and** shows instructions for Hyprland, because Hyprland does not reliably
run XDG autostart. Omarchy keeps user autostart in
`~/.config/hypr/autostart.conf` — add:

```ini
exec-once = peernotes --hidden
```

`--hidden` starts the app with no window (tray + background sync only).

## Quick capture (global shortcut)

Electron `globalShortcut` does not work on Wayland. Instead, use the CLI
single-instance flag: `peernotes --quick-note` opens the quick-capture window
in the already-running app (starting it hidden first if it is not running).

Hyprland binding, e.g.:

```ini
bind = SUPER ALT, N, exec, peernotes --quick-note
```

Optional floating rule for the capture window:

```ini
windowrulev2 = float, title:^(PeerNotes Quick Note)$
```

## Secrets / keyring

Secrets are stored in the app data directory, exactly like on Windows — there
is **no GNOME keyring dependency**. `libsecret` is only an _optional_
dependency (used by Electron's safeStorage if present).

## Building Linux packages (maintainers)

- Build on Linux only: a native machine, WSL2 Ubuntu 24.04, or Docker
  (`electronuserland/builder`). **Do not cross-build Linux packages from
  Windows.**
- The `pacman` target needs `bsdtar`/`fpm` in the build environment.
- From `apps/desktop`:

  ```sh
  npm run typecheck && npm run build:renderer
  npx electron-builder --linux AppImage deb pacman --x64
  ```

  Artifacts land in `release/`: `PeerNotes-0.1.0-x86_64.AppImage`,
  `peernotes_0.1.0_amd64.deb`, `peernotes-0.1.0-x86_64.pacman` (`rpm` optional —
  add it to the command and uncomment it in `electron-builder.yml`).

- AUR: `packaging/aur/PKGBUILD` is a **template** for `peernotes-bin`. At
  release time fill in owner/version/asset name/sha256, then generate the
  metadata: `makepkg --printsrcinfo > .SRCINFO`.
- Run the GATE I0 checks before relying on packaged builds: Gate-0-style
  checks in Electron on Linux x64. Native addon prebuilds exist for
  `linux-x64` (rocksdb-native, sodium-native, udx-native, quickbit-native,
  simdle-native, fs-native-extensions).

## Verify on a real Omarchy install

- [ ] Install works: `yay -S peernotes-bin` (or `sudo pacman -U`), `peernotes` on `PATH`
- [ ] App opens from the desktop entry; runs under Wayland (ozone), HiDPI scaling OK
- [ ] Tray icon appears in Waybar's `tray` module; menu actions work
- [ ] Close → hides to tray, sync continues; tray **Quit** exits the process
- [ ] Autostart line (`exec-once = peernotes --hidden`) starts it hidden at login
- [ ] `bind = SUPER ALT, N, exec, peernotes --quick-note` opens the capture window
- [ ] Capture window floats (`windowrulev2 = float, title:^(PeerNotes Quick Note)$`)
- [ ] `peernotes://link?c=<8 digits>` opens the Join flow with the code filled in; joining needs admin approval
- [ ] Suspend/resume → catch-up sync runs (powerMonitor/logind)
- [ ] System dark/light switch is picked up (`nativeTheme`), system font fallback when Inter is disabled
- [ ] Two devices on the same topic: edits appear ≤ 2 s; Wi-Fi off/on and sleep/wake catch up without clicks
