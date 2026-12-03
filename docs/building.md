# Build and run CallTale locally

## You need

- Node.js 24 and pnpm 10.7.0
- CMake
- **Mac:** Xcode Command Line Tools
- **Windows:** Rust, the Vulkan SDK, Visual Studio C++ Build Tools
- **Linux:** Rust, the Vulkan SDK, `libpulse-dev`, `pkg-config`

## Run it

```sh
git clone https://github.com/hythevc/yogurt.git
cd yogurt
pnpm install --frozen-lockfile
pnpm -C app native   # builds the audio, system and transcription helpers (first time, and after they change)
pnpm dev             # opens CallTale from source
```

The first run downloads the AI models, like the installed app.

- **Separate development profile:** `YOGURT_USER_DATA=/tmp/calltale-dev pnpm dev` starts with its own meetings and models.
- **Without models:** `YOGURT_FAKE=1 pnpm dev` swaps in a fake transcriber, notes model and call audio, so the whole app runs in seconds.

## Test

```sh
pnpm -C app typecheck
pnpm -C app test   # unit tests
pnpm -C app e2e    # builds, then drives the app with Playwright in fake mode
```

## Build an installer

```sh
pnpm -C app build
pnpm -C app exec electron-builder --mac --publish never   # or --win, --linux, on that platform
```

Installers land in `app/dist/`. See `app/scripts/release-mac.sh` for signing and notarization with your Apple Developer team.

## Release

`sh app/scripts/release.sh X.Y.Z` sets the version, tags it and pushes to `hythevc/yogurt`. GitHub Actions builds Mac, Windows and Linux and publishes one release once all three builds pass. Installed copies update from the same repository.

Optional research publishing uses the `CALLTALE_SUPABASE_URL` and `CALLTALE_SUPABASE_PUBLISHABLE_KEY` GitHub Actions variables. The build forwards them to Electron's main process. For local builds, set `MAIN_VITE_CALLTALE_SUPABASE_URL` and `MAIN_VITE_CALLTALE_SUPABASE_PUBLISHABLE_KEY` before building. Use the Supabase project's publishable key.
