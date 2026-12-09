# Easy Video Editor

A simple, offline video editor for YouTube commentary and everyday editing. It runs on Windows (and Mac), needs no internet connection, and has three workspaces:

- **Video**: import clips, trim, split, insert clips in between, picture-in-picture overlays, pictures, captions and text, blur boxes.
- **Audio**: sound from every video is placed on its own track automatically. Separate Voice, Music and Sound-effect tracks, volume and fades, a mixer with level meters, one-click background-noise removal and voice clean-up, and auto-ducking (music lowers while you talk).
- **Effects**: transitions (crossfade, fade from/to black), punch-in and slow zooms, shake, color looks, blur, speed (slow motion / fast forward) and reverse.

Export presets for **YouTube (16:9)** and **YouTube Shorts (9:16)** at 720p, 1080p, 1440p or 4K.

## Download

Open the **Releases** page of this repository and download `Easy-Video-Editor-Setup-x.y.z.exe`. Double-click it to install.
Windows may say "Windows protected your PC" because the app isn't code-signed: click **More info**, then **Run anyway**.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| Space | Play / pause |
| J / K / L | Backward / stop / forward (press again for faster) |
| ← / → | One frame back / forward (Shift: one second) |
| ↑ / ↓ | Previous / next cut |
| S or Ctrl+B | Split at the playhead |
| Delete | Delete selected clips |
| Ctrl+C / X / V | Copy / cut / paste at the playhead |
| Ctrl+D | Duplicate |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+A | Select all |
| Click / Ctrl+click / Shift+click | Select / add or remove / select range |
| Alt+click | Select a clip without its linked sound |
| T | Add a caption |
| M | Add a marker |
| N | Snapping on/off |
| + / − | Zoom timeline |
| 1 / 2 / 3 | Video / Audio / Effects workspace |
| Ctrl+I / S / O / N / E | Import / save / open / new / export |

## For developers

Built with Electron, React and TypeScript. FFmpeg is bundled (via `ffmpeg-static` and `ffprobe-static`) for analysis, audio clean-up and exporting.

```bash
npm install
npm run dev          # run the app with hot reload
npm run typecheck
npm test             # renders a sample project with FFmpeg and checks the result
npm run dist:win     # build the Windows installer (on Windows)
```

Every push to `main` builds the Windows installer and a Mac app with GitHub Actions (`.github/workflows/build.yml`) and publishes the Windows installer on the Releases page.

Source layout:

- `src/main`: the background process (file access, FFmpeg, export).
- `src/main/exportPlan.ts`: turns a project into one FFmpeg command.
- `src/renderer`: the editor window (React). `engine/preview.ts` plays the timeline live; `store.ts` holds the project and all editing operations.
- `src/shared/types.ts`: the project data model, shared by both.
