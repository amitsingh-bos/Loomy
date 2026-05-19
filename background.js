// Service worker — orchestrates recording and screenshot flows
const RECORDER_WINDOW = { width: 420, height: 220 };

// Holds the resolve() for the current pending area-selection promise
let pendingSelectionResolve = null;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'START_RECORDING') {
    launchRecorder(msg.options).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'OPEN_PREVIEW') {
    chrome.tabs.create({ url: chrome.runtime.getURL('preview.html') });
    return false;
  }
  if (msg.type === 'TAKE_SCREENSHOT') {
    handleScreenshot(msg.screenshotType, msg.tabId).catch(console.error);
    return false;
  }
  // Response from the screenshot-overlay.js content script
  if (msg.type === 'SCREENSHOT_SELECTION') {
    if (pendingSelectionResolve) {
      pendingSelectionResolve(msg.cancelled ? null : msg.rect);
      pendingSelectionResolve = null;
    }
    return false;
  }
  // DOWNLOAD_BLOB_URL removed — preview.js downloads via <a download> in its own tab
});

// ── Recording ─────────────────────────────────────────────────────────────────

async function launchRecorder(options) {
  await chrome.storage.local.set({ pendingRecording: options });
  await chrome.windows.create({
    url:    chrome.runtime.getURL('recorder.html'),
    type:   'popup',
    width:  RECORDER_WINDOW.width,
    height: RECORDER_WINDOW.height,
    focused: true,
  });
}

// ── Screenshots ───────────────────────────────────────────────────────────────

async function handleScreenshot(type, tabId) {
  // Resolve the target tab if the popup didn't pass one
  if (!tabId) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    tabId = tab.id;
  }

  // Bring the tab's window to the front — captureVisibleTab requires the
  // window to actually be focused, not just have an active tab inside it.
  const tabInfo = await chrome.tabs.get(tabId);
  let { windowId } = tabInfo;
  let tabUrl = tabInfo.url || '';

  // chrome://, chrome-extension://, and devtools:// pages block content-script
  // injection. For selected-area / full-page, find the most recent http/https
  // tab in the same window; fall back to visible only if none exists.
  if (/^(chrome|chrome-extension|devtools):\/\//.test(tabUrl) && type !== 'visible') {
    const siblings = await chrome.tabs.query({ windowId });
    const scriptable = siblings.filter(t => /^https?:\/\//.test(t.url || ''));
    if (scriptable.length > 0) {
      // Prefer the tab the user was on most recently (highest index ≈ last opened)
      const best = scriptable[scriptable.length - 1];
      tabId  = best.id;
      tabUrl = best.url || '';
    } else {
      type = 'visible';
    }
  }

  await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(windowId, { focused: true });
  await sleep(150); // let the window paint before we capture

  let blob;
  const filename = `loomy-screenshot-${fmtDate(new Date())}.png`;

  try {
    if (type === 'visible') {
      blob = await captureVisible(windowId);

    } else if (type === 'selected-area') {
      // Give the popup a moment to finish closing before injecting the overlay
      await sleep(100);
      await chrome.scripting.executeScript({
        target: { tabId },
        files:  ['screenshot-overlay.js'],
      });
      const rect = await waitForSelection();
      if (!rect) return; // user cancelled
      // Wait one frame for the overlay DOM node to finish being removed
      await sleep(80);
      blob = await captureAndCrop(tabId, windowId, rect);

    } else if (type === 'full-page') {
      blob = await captureFullPage(tabId, windowId);
    }
  } catch (err) {
    console.error('Screenshot failed:', err);
    return;
  }

  if (!blob) return;

  // Get image dimensions from the blob
  const dims = await blobDimensions(blob);

  await saveScreenshotToIDB({ blob, filename, ...dims });
  chrome.tabs.create({ url: chrome.runtime.getURL('screenshot-result.html') });
}

// Capture just the current visible viewport
async function captureVisible(windowId) {
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  return dataUrlToBlob(dataUrl);
}

// Capture visible tab then crop to the user's selected rectangle
async function captureAndCrop(tabId, windowId, rect) {
  const [{ result: rawDpr }] = await chrome.scripting.executeScript({
    target: { tabId },
    func:   () => window.devicePixelRatio || 1,
  });
  const dpr = rawDpr || 1;

  // Re-assert focus immediately before capture; the user's drag may have shifted it
  await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(windowId, { focused: true });
  await sleep(120);

  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  const src     = dataUrlToBlob(dataUrl);
  const bitmap  = await createImageBitmap(src);

  const scale  = dpr;
  const canvas = new OffscreenCanvas(
    Math.round(rect.width  * scale),
    Math.round(rect.height * scale)
  );
  const ctx = canvas.getContext('2d');
  ctx.drawImage(
    bitmap,
    Math.round(rect.x * scale), Math.round(rect.y * scale),
    Math.round(rect.width  * scale), Math.round(rect.height * scale),
    0, 0,
    Math.round(rect.width  * scale), Math.round(rect.height * scale)
  );
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/png' });
}

// Scroll through the entire page and stitch captures into one image
async function captureFullPage(tabId, windowId) {
  const [{ result: m }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      totalHeight:    Math.max(document.body.scrollHeight,    document.documentElement.scrollHeight),
      viewportHeight: Math.round(window.innerHeight),
      viewportWidth:  Math.round(window.innerWidth),
      origScrollX:    window.scrollX,
      origScrollY:    window.scrollY,
      dpr:            window.devicePixelRatio || 1,
    }),
  });

  const { totalHeight, viewportHeight, viewportWidth, origScrollX, origScrollY, dpr } = m;

  const canvas = new OffscreenCanvas(
    Math.round(viewportWidth  * dpr),
    Math.round(totalHeight    * dpr)
  );
  const ctx = canvas.getContext('2d');

  // Scroll to the very top before we start
  await scriptedScroll(tabId, 0, 0);
  await sleep(300);

  let targetY = 0;
  while (true) {
    // Actual scroll position Chrome ended up at (clamped by page bounds)
    const [{ result: actualY }] = await chrome.scripting.executeScript({
      target: { tabId },
      func:   () => window.scrollY,
    });

    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    const bitmap  = await createImageBitmap(dataUrlToBlob(dataUrl));
    ctx.drawImage(bitmap, 0, Math.round(actualY * dpr));
    bitmap.close();

    // Stop once we've captured beyond the page bottom
    if (actualY + viewportHeight >= totalHeight) break;

    targetY += viewportHeight;
    await scriptedScroll(tabId, 0, targetY);
    // 600 ms: keeps us well under Chrome's 2-captures/sec quota (needs ≥500 ms)
    // and gives lazy-loaded images time to appear before the next capture.
    await sleep(600);
  }

  // Restore the original scroll position
  await scriptedScroll(tabId, origScrollX, origScrollY);

  return canvas.convertToBlob({ type: 'image/png' });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function scriptedScroll(tabId, x, y) {
  return chrome.scripting.executeScript({
    target: { tabId },
    func:   (sx, sy) => window.scrollTo({ left: sx, top: sy, behavior: 'instant' }),
    args:   [x, y],
  });
}

function waitForSelection() {
  return new Promise((resolve) => {
    pendingSelectionResolve = resolve;
    // Auto-cancel after 3 minutes of inactivity
    setTimeout(() => {
      if (pendingSelectionResolve === resolve) {
        pendingSelectionResolve = null;
        resolve(null);
      }
    }, 180_000);
  });
}

function dataUrlToBlob(dataUrl) {
  const [header, b64] = dataUrl.split(',');
  const mime   = header.match(/:(.*?);/)[1];
  const binary = atob(b64);
  const bytes  = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function blobDimensions(blob) {
  try {
    const bmp = await createImageBitmap(blob);
    const w = bmp.width; const h = bmp.height;
    bmp.close();
    return { width: w, height: h };
  } catch {
    return { width: null, height: null };
  }
}

function saveScreenshotToIDB(record) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('loomy', 1);
    req.onupgradeneeded = (e) => e.target.result.createObjectStore('recordings');
    req.onsuccess = (e) => {
      const db = e.target.result;
      const tx = db.transaction('recordings', 'readwrite');
      tx.objectStore('recordings').put(record, 'last_screenshot');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror    = () => { db.close(); reject(tx.error); };
    };
    req.onerror = () => reject(req.error);
  });
}

function fmtDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}_` +
         `${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

// ── Keyboard shortcut ─────────────────────────────────────────────────────────

chrome.commands?.onCommand.addListener((command) => {
  if (command === 'start-quick') chrome.action.openPopup();
});

// ── Scheduled recordings ──────────────────────────────────────────────────────
// Flow: alarm fires → open the meeting tab → wait for it to load → show a
// notification AND open the recorder window pre-pointed at that tab. The user
// confirms with one click; recording then uses chrome.tabCapture so there's no
// native screen-picker prompt.

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm.name.startsWith('sched-')) return;
  try {
    await handleScheduledAlarm(alarm.name);
  } catch (err) {
    console.error('Scheduled alarm failed:', err);
  }
});

async function handleScheduledAlarm(scheduleId) {
  const { schedules = {} } = await chrome.storage.local.get('schedules');
  const schedule = schedules[scheduleId];
  if (!schedule) return;

  // Remove from store so it doesn't fire again
  delete schedules[scheduleId];
  await chrome.storage.local.set({ schedules });

  // Open the meeting URL in a new active tab
  const tab = await chrome.tabs.create({ url: schedule.url, active: true });

  // Wait for the tab to finish loading (max 30 seconds)
  await waitForTabLoad(tab.id, 30000);

  // If it's a Google Meet URL, attempt to auto-click "Join now" after a short delay
  if (/meet\.google\.com/i.test(schedule.url)) {
    setTimeout(() => tryClickMeetJoin(tab.id).catch(() => {}), 2500);
  }

  // Stash the scheduled recording context for the recorder window
  await chrome.storage.local.set({
    pendingScheduledRecording: {
      scheduleId,
      tabId: tab.id,
      url: schedule.url,
      mic: schedule.mic,
      scheduledFor: schedule.whenMs,
    },
  });

  // Open the recorder window (focused so user can click Start)
  await chrome.windows.create({
    url:    chrome.runtime.getURL('recorder.html?mode=scheduled'),
    type:   'popup',
    width:  RECORDER_WINDOW.width,
    height: RECORDER_WINDOW.height + 40,
    focused: true,
  });

  // Show a system notification as a fallback in case the window is missed
  chrome.notifications?.create('loomy-' + scheduleId, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: 'Your scheduled recording is ready',
    message: 'Click Start in the Loomy window to begin recording.',
    priority: 2,
  });
}

function waitForTabLoad(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; chrome.tabs.onUpdated.removeListener(listener); resolve(); } };
    const listener = (id, info) => { if (id === tabId && info.status === 'complete') finish(); };
    chrome.tabs.onUpdated.addListener(listener);
    setTimeout(finish, timeoutMs);
  });
}

async function tryClickMeetJoin(tabId) {
  // Best-effort: click "Join now" if the user has the meeting open and the
  // button is present. Fails silently otherwise.
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const labels = ['join now', 'ask to join'];
        const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
        const btn = buttons.find((b) => {
          const t = (b.textContent || '').trim().toLowerCase();
          return labels.some((l) => t === l || t.startsWith(l));
        });
        if (btn) btn.click();
      },
    });
  } catch (_) {
    /* page may not allow scripting, ignore */
  }
}
