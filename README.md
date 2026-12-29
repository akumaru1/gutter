# Gutter

Android comic reader for a self-hosted [Codex](https://github.com/ajslater/codex) server, with panel by panel reading. Built and tested against Codex 2.9.2.

## Features

- Browse Codex folders and stream pages
- Sort folders by name, newest or oldest added, unread first, or number of pages. The order in Codex itself does not change
- Panel by panel view with adjustable darkness around the panel
- Zoom in on dialogue: a panel that barely grows when framed is read as the whole panel, the speech balloons, then the whole panel again. Balloons that can be read together share one stop. Touching balloons are read together, and the view does not go back to one it has already shown. Pages where no panels were found stay a plain full page
- Pinch and double tap zoom, page viewer, page slider, volume buttons
- Panel editor: resize, merge, split, add, remove, reorder, restore
- Pages the detector is not sure about stay as a full page
- Two addresses for the same Codex server, such as home and outside, switched with one tap on the Account page
- Downloads for offline reading, and two-way progress sync with Codex. If another device is further in the comic you have open, the app asks before it replaces that page

## How it is built

| Path | What it does |
|---|---|
| `src/.../Core.java` | Codex API, sign in, page cache, downloads, storage. No Android classes |
| `src/.../MainActivity.java` | WebView shell, volume buttons, full screen |
| `src/.../DownloadService.java` | Keeps downloads running in the background |
| `assets/detect.js` | Panel and speech balloon detection |
| `assets/reader.js` | Reader, gestures, panel editor |
| `assets/app.js` | Library, downloads, progress sync |

## Install

Download the APK from the [latest release](https://github.com/akumaru1/gutter/releases/latest). Every version is on the [Releases page](https://github.com/akumaru1/gutter/releases).

## Build

On Ubuntu, no Android Studio needed:

```bash
sudo apt install openjdk-21-jdk-headless aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 android-framework-res
./build.sh
```

This creates `Gutter.apk`. To update an installed app, build with the same `gutter.keystore` and its password in `keystore.pass`. Both are ignored by git.

## Release

1. Raise `versionCode` and `versionName` in `AndroidManifest.xml`.
2. Run `./build.sh` with the original key and commit the new `Gutter.apk`.
3. Merge to `main`. `.github/workflows/release.yml` publishes the APK as a new release.

## Known limits

- While a filter or search is left on in Codex, Codex can refuse to mark other comics as read or unread. The page itself still syncs, and the app sends the rest once the filter is cleared.
- Panel detection is weaker on overlapping panels and can be wrong. Fix those pages in the panel editor.
- Speech balloons are found by their lettering. White balloons and boxed captions work best. Dark or oddly shaped ones can be missed.
- No iPad or PC version.
