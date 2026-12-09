# Install

There is no hosted release yet: you build the package yourself (it takes a few minutes) and install it from `desktop/release/`. You also need at least one agent CLI installed and logged in: GitHub Copilot CLI, [Claude Code](https://www.anthropic.com/claude-code), [Codex CLI](https://github.com/openai/codex) or [Kiro CLI](https://kiro.dev).

## Linux

```bash
cd desktop/release
sudo apt install ./uterm-desktop_2.6.0_amd64.deb   # installs or replaces; close uTerm first
# or, without installing:
chmod +x uTerm-2.6.0.AppImage && ./uTerm-2.6.0.AppImage
```

For the default spoken voice: `sudo apt install espeak-ng`.

## macOS (Apple Silicon)

Unzip `uTerm-2.6.0-arm64-mac.zip`, move `uTerm.app` to `/Applications`, then, because the build is unsigned:

```bash
xattr -cr /Applications/uTerm.app && codesign --force --deep --sign - /Applications/uTerm.app
```

## Build the packages

```bash
cd desktop
npm run package        # Linux: release/*.AppImage and release/*.deb
npm run package:mac    # macOS zips, arm64 and x64. Run it on a Mac
```

Cross-building the macOS zip from Linux:

```bash
npm run build && MAC_ARCH=arm64 npx electron-builder --mac --config build/mac-config.cjs -c.npmRebuild=false
```

::: tip The Whisper model
The Whisper model (about 77 MB) is bundled into both packages. Fetch it first with `./scripts/fetch-stt-model.sh` if `desktop/build/models` is empty.
:::

## Where your data lives

One SQLite file: `~/.config/echo-term-desktop/data/uterm.db` on Linux, `~/Library/Application Support/uTerm/data/uterm.db` on macOS.
