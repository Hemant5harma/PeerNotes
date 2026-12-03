# PeerNotes mark

The mark is a lowercase “p” whose bowl is a ring of three linked peers: notes
synced between your own devices, with no server.

| Master                    | Use                                                                   |
| ------------------------- | --------------------------------------------------------------------- |
| `peernotes-mark.svg`      | Light-theme full-colour glyph, transparent; light splash              |
| `peernotes-mark-dark.svg` | Dark-theme glyph, transparent; dark splash and adaptive foreground    |
| `peernotes-mark-mono.svg` | Flat monochrome glyph; Android themed icons and future template icons |
| `peernotes-tile.svg`      | Rounded dark-paper tile; launcher, favicon, desktop and README        |

Colours come from `packages/shared/src/palette.ts`:

| Palette name | Light     | Dark      |
| ------------ | --------- | --------- |
| teal         | `#075E5A` | `#45C4BB` |
| iris         | `#5B6CF0` | `#8591FF` |
| amber        | `#B87406` | `#D9982B` |

The tile and adaptive background use default dark paper `#15191F`.
The only brand-only colour is mono `#000000`.

Keep clear space of at least 1/4 of the mark width on all sides. The minimum
size is 16 px (tile). The master glyph already sits inside Android's 66 % safe
zone (a circle of radius 338 on 1024), so the adaptive foreground and monochrome
layers render it at 0.92 for a small margin.

| Output                                           | Size                                                    | Source          |
| ------------------------------------------------ | ------------------------------------------------------- | --------------- |
| `apps/mobile/assets/icon.png`                    | 1024                                                    | tile            |
| `apps/mobile/assets/android-icon-foreground.png` | 1024 (glyph scaled to the 66 % safe zone, transparent)  | mark-dark       |
| `apps/mobile/assets/android-icon-background.png` | 1024                                                    | solid `#15191F` |
| `apps/mobile/assets/android-icon-monochrome.png` | 1024 (safe zone, transparent)                           | mono            |
| `apps/mobile/assets/splash-icon.png`             | 1024 (transparent, glyph only)                          | mark            |
| `apps/mobile/assets/splash-icon-dark.png`        | 1024 (transparent, glyph only)                          | mark-dark       |
| `apps/mobile/assets/favicon.png`                 | 48                                                      | tile            |
| `apps/desktop/build/icon.png`                    | 512                                                     | tile            |
| `apps/desktop/build/icon-1024.png`               | 1024 (`.icns`-ready source for the planned macOS build) | tile            |
| `apps/desktop/build/icon.ico`                    | 16–256                                                  | tile            |
| `apps/desktop/build/icon.icns`                   | 16–1024                                                 | tile            |
| `brand/peernotes-logo.png`                       | 256 (README)                                            | tile            |

Regenerate: `npm run brand:generate` (needs `npm ci`; uses the Electron from
apps/desktop; outputs are committed).

After icon changes, Android needs `npx expo prebuild --platform android --clean`
from `apps/mobile` to replace previously generated assets.

PeerNotes is an Apache-2.0 project; the mark is part of the project.
