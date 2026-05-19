# Loomy — Chrome Screen Recorder with Voice

A Loom-style Chrome extension for recording your screen with microphone, system audio, and an optional webcam overlay. Records locally — nothing leaves your machine.

## Features

- Record the entire screen, a single window, or a single browser tab
- Capture microphone audio (with device picker)
- Optionally capture system audio (Chrome will offer this when you pick a tab or share-with-audio)
- Webcam overlay in a draggable picture-in-picture window
- Pause / resume / cancel controls
- Preview + download as `.webm` when you stop

## Install (developer mode)

1. Open Chrome and go to `chrome://extensions`
2. Toggle **Developer mode** on (top right)
3. Click **Load unpacked**
4. Select this folder (the one containing `manifest.json`)
5. The Loomy icon will appear in your toolbar — pin it for quick access

## Use it

1. Click the Loomy icon
2. Choose what to record (Screen / Window / Tab)
3. Toggle Microphone, Webcam, and System audio as you like
4. Click **Start Recording**
5. A small control window appears with a live timer + Pause/Stop/Cancel
6. Chrome's native sharing prompt asks which screen/window/tab to capture
7. When you stop, a preview tab opens — review, then click **Download** to save the `.webm`

## File map

```
manifest.json      Chrome MV3 manifest
background.js      Service worker — opens the recorder window
popup.html/.css/.js   Toolbar popup with recording options
recorder.html/.js  Small control window — runs MediaRecorder
camera.html        Tiny webcam overlay window
preview.html/.js   Post-recording preview + download
icons/             Toolbar icons (16/32/48/128)
```

## How it works

- The popup gathers options and stores them in `chrome.storage.local`
- The service worker opens `recorder.html` as a Chrome popup window (so the recording controls survive even when the popup closes)
- `recorder.js` calls `getDisplayMedia()` for the screen, `getUserMedia()` for the mic, then merges audio tracks via the Web Audio API into a single `MediaStream`
- `MediaRecorder` writes WebM chunks; on stop, they're combined into a Blob, exposed via a blob URL, and opened in `preview.html`
- The download uses `chrome.downloads.download()` so the user picks where to save

## Notes & limitations

- Output is WebM (VP9/Opus when available, falling back to VP8 or H.264). To convert to MP4, run `ffmpeg -i recording.webm -c copy recording.mp4` (or re-encode for max compatibility: `ffmpeg -i recording.webm -c:v libx264 -c:a aac recording.mp4`).
- System audio capture is only offered by Chrome when sharing a tab or, on some platforms, an entire screen.
- Recording stops automatically if you click Chrome's "Stop sharing" bar.
- This is a local-only recorder — there is no upload / sharing-link service like Loom's. Add your own backend if you want that.

## Privacy

No data is collected. Recordings live as a Blob in memory until you download them. The extension requests broad permissions (`<all_urls>`, `tabCapture`, `desktopCapture`) only to support tab recording on any site.
