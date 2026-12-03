# CallTale Desktop

CallTale Desktop uses the Yogurt desktop recorder and its local transcription, meeting search, summaries and backups. It runs in its own CallTale application profile. Existing Yogurt users can export a ZIP backup and import it in **Settings → Backup → Import notes**. Keep the original application profile and backup until you have checked the imported library. The source remains available under the project's MIT license and retains its third-party notices.

## Bring over meetings from the earlier CallTale app

In the earlier Mac app, find the Markdown mirror location under **Settings → Meeting Notes**. In CallTale Desktop, choose **Settings → Backup → Import CallTale notes** and select the meeting `.md` files, including `notes.md` inside a meeting package. The files need the `openoats/v1` format and the original session identifier placed there by the exporter. Import keeps the title, date, notes and transcript, and skips sessions already present, including sessions in Trash. The transcript has the timing precision of the original Markdown. If an utterance starts after the exported rounded duration, the imported duration extends to that start. Use smaller selections for libraries above the per-import 64 MiB or 100,000-utterance limit. The importer leaves the files in place. Recordings, linked attachments and unexported sessions have no equivalent in this import path.

## Publish a meeting to team research

Configure the build environment for Electron's main process before running `corepack pnpm -C app build`:

```bash
export MAIN_VITE_CALLTALE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
export MAIN_VITE_CALLTALE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY
```

Use the existing CallTale team project's browser publishable key, or its legacy `anon` key. The build remains local-only when either value is missing. The existing project must have the research v2 database contract, email OTP template, and active project memberships. Sign-in requires an existing account. The desktop session keeps the access token in memory and asks the user to sign in again after expiry or app restart.

From a finished meeting, open **Copy → Publish to research**. Sign in, choose a project you can edit, and select your notes, summary, or transcript. Confirm after reviewing the exact title and text. The selected text becomes a source visible to that project’s members. Audio stays local. A source supports up to 32,768 UTF-8 bytes and 1,000 paragraphs. The same selection for an account, project and meeting updates the same source through versioned writes. A no-op retry of an identical saved snapshot leaves its revision intact.

Before a hosted rollout, confirm with a test owner and a second member that the source appears with the expected version in the existing web or iOS workspace. Remove the second member and confirm their project access ends. Demote a desktop editor before they confirm a preview and ensure the project rejects the write. Keep signing and installed platform checks separate from synthetic tests.
