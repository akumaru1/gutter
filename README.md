# Gutter

Android comic reader for a self-hosted [Codex](https://github.com/ajslater/codex) server, with panel by panel reading. Built and tested against Codex 2.9.2.

## Features

- Browse Codex folders and stream pages
- Panel by panel view with adjustable darkness around the panel
- Pinch and double tap zoom, page viewer, page slider, volume buttons
- Panel editor: resize, merge, split, add, remove, reorder, restore
- Pages the detector is not sure about stay as a full page
- Downloads for offline reading, and two-way progress sync with Codex

## How it is built

| Path | What it does |
|---|---|
| `src/.../Core.java` | Codex API, sign in, page cache, downloads, storage. No Android classes |
| `src/.../MainActivity.java` | WebView shell, volume buttons, full screen |
| `src/.../DownloadService.java` | Keeps downloads running in the background |
| `assets/detect.js` | Panel detection |
| `assets/reader.js` | Reader, gestures, panel editor |
| `assets/app.js` | Library, downloads, progress sync |

## Build

On Ubuntu, no Android Studio needed:

```bash
sudo apt install openjdk-21-jdk-headless aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 android-framework-res
./build.sh
```

This creates `Gutter.apk`. To update an installed app, build with the same `gutter.keystore` and its password in `keystore.pass`. Both are ignored by git.

## Known limits

- Panel detection is weaker on overlapping panels and can be wrong. Fix those pages in the panel editor.
- No iPad or PC version.
