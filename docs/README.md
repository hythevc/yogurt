# CallTale help

CallTale records your microphone and call audio, transcribes the meeting, and writes a Summary alongside your own notes. Processing stays on your computer. No bot joins the call.

## Install

Check [CallTale releases](https://github.com/hythevc/yogurt/releases) for installers, or [build from source](building.md). Every computer needs at least 8 GB of memory.

- **Mac:** Apple Silicon, macOS 14.4 or later. Open the DMG, drag CallTale into Applications, then open it from Applications.
- **Windows:** Windows 10 version 2004 or later, x64. Run the `.exe` installer.
- **Linux:** x64, Ubuntu 22.04 or a compatible newer system, with PulseAudio or PipeWire. Make the `.AppImage` executable in its file properties, then open it. If it doesn't open, install FUSE 2 first: `sudo apt install libfuse2` on Ubuntu 22.04, `sudo apt install libfuse2t64` on 24.04 and newer. GNOME needs the AppIndicator extension to show the tray icon.

On first run, CallTale downloads the models it needs. Windows and Linux also check transcription speed and stop setup if the computer cannot keep up. Recording works as soon as setup finishes. The notes model keeps downloading in the background, and notes and questions work offline once it's in.

CallTale can identify speakers in supported call apps on Mac, Windows and Linux. On Mac it reads the calendars already on your computer. On Windows and Linux, connect a private calendar link in Settings.

## Mac permissions

Microphone and call audio access let CallTale hear both sides of a meeting. Allow them during setup, or open Settings in CallTale to change them later. macOS lists call audio under Screen & System Audio Recording.

The other permissions are optional:

- **Calendar:** show upcoming meetings and use their titles and attendees.
- **Notifications:** offer to take notes when a call starts.
- **Accessibility:** read speaker names from supported call apps.

If a permission is off, use its button in CallTale's Settings to open the right system pane. After changing it, return to CallTale. Recording always waits for your click.

## Privacy

CallTale processes audio, transcripts, notes and questions on your computer. It sends content when you explicitly publish a research note in a build with publishing configured.

CallTale connects to the internet to download models from Hugging Face, to get Apple's optional on-device speech assets (on a Mac), and to check CallTale releases for updates. After setup it downloads a smaller notes model in the background, then the best one your computer can run. This can take about 14 GB on a Mac with 64 GB of memory or about 63 GB with 96 GB or more. When enabled, updates download in the background and install when you quit. Copying and exporting stay local.

If you [connect an AI app](#connect-an-ai-app), it may send what it reads to its own online model.

## Your data

Meetings, recordings, settings and downloaded models live here:

| Computer | Folder |
| --- | --- |
| Mac | `~/Library/Application Support/CallTale` |
| Windows | `%APPDATA%\CallTale` |
| Linux | `~/.config/CallTale` (or `$XDG_CONFIG_HOME/CallTale` if set) |

## Backup and restore

Finish any recording, then open **Settings → Backup** to export your meetings and audio to one ZIP file. Meetings in the Trash are not included.

Import a backup from the same section. It adds meetings that are missing and leaves existing meetings unchanged. Backups work across Mac, Windows and Linux.

CallTale and Yogurt use separate data folders. Export a backup from Yogurt and import it in CallTale to bring over existing meetings.

## Connect an AI app

In **Settings → AI apps**, turn on access, copy the helper command, and add it as a local MCP server in your AI app. MCP lets that app read your meetings, notes and transcripts; it cannot change them. CallTale does not edit the other app's configuration.

Access is off by default. A connected AI app may send what it reads to its own online model. Turn access off in CallTale to stop further reads.

## Uninstall

Quit CallTale first. On Mac, move CallTale from Applications to the Trash. On Windows, uninstall it from Settings → Apps. On Linux, delete the AppImage.

Removing the app keeps your data. To remove that too, export a backup if you want one, then delete the CallTale data folder listed above. This permanently removes your local meetings, recordings, settings and models.

## Report a problem

[Open a GitHub issue](https://github.com/hythevc/yogurt/issues) with your operating system, CallTale version, what you did, what you expected and what happened. Leave private meeting content out of screenshots and reports.
