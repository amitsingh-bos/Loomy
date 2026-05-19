// Service worker — orchestrates recording flow
const RECORDER_WINDOW = { width: 420, height: 220 };

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'START_RECORDING') {
    launchRecorder(msg.options).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'OPEN_PREVIEW') {
    chrome.tabs.create({ url: chrome.runtime.getURL('preview.html') });
    return false;
  }
  // DOWNLOAD_BLOB_URL removed — preview.js now downloads via <a download> in its own tab
});

async function launchRecorder(options) {
  // Save options for the recorder window to read
  await chrome.storage.local.set({ pendingRecording: options });

  // Open a small recorder window (persists outside the popup)
  const url = chrome.runtime.getURL('recorder.html');
  await chrome.windows.create({
    url,
    type: 'popup',
    width: RECORDER_WINDOW.width,
    height: RECORDER_WINDOW.height,
    focused: true,
  });
}

// Keyboard shortcut — Ctrl/Cmd + Shift + R
chrome.commands?.onCommand.addListener((command) => {
  if (command === 'start-quick') {
    chrome.action.openPopup();
  }
});
