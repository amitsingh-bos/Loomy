// Popup — authentication gate + mode toggle (video / screenshot)
// auth.js is loaded before this script and provides getAuthToken / getUserInfo / revokeToken

const authScreen  = document.getElementById('auth-screen');
const mainScreen  = document.getElementById('main-screen');
const signInBtn   = document.getElementById('sign-in-btn');
const authError   = document.getElementById('auth-error');
const signOutBtn  = document.getElementById('sign-out-btn');
const userAvatar  = document.getElementById('user-avatar');
const userEmail   = document.getElementById('user-email');

// ── Boot: check for a cached token silently ────────────────────────────────
// Both screens start hidden — show whichever is appropriate after the silent
// auth check, so the auth screen never flashes while we're logged in.
(async () => {
  const token = await getAuthToken(false);
  if (token) {
    await enterMainScreen(token);
  } else {
    authScreen.hidden = false;
  }
})();

// ── Sign in ────────────────────────────────────────────────────────────────
signInBtn.addEventListener('click', async () => {
  setSignInState('loading');
  try {
    const token = await getAuthToken(true);
    await enterMainScreen(token);
  } catch (err) {
    showAuthError(friendlyAuthError(err.message));
    setSignInState('idle');
  }
});

// ── Sign out ───────────────────────────────────────────────────────────────
signOutBtn.addEventListener('click', async () => {
  signOutBtn.disabled    = true;
  signOutBtn.textContent = 'Signing out…';
  await revokeToken();
  mainScreen.hidden = true;
  authScreen.hidden = false;
  signOutBtn.disabled    = false;
  signOutBtn.textContent = 'Sign out';
});

// ── Show main screen ───────────────────────────────────────────────────────
async function enterMainScreen(token) {
  try {
    const info = await getUserInfo(token);
    userEmail.textContent = info.email || 'Google Account';
    if (info.picture) { userAvatar.src = info.picture; userAvatar.hidden = false; }
  } catch {
    userEmail.textContent = 'Google Account';
  }
  authScreen.hidden = true;
  mainScreen.hidden = false;
  initUI();
}

// ── Init UI after authentication ───────────────────────────────────────────
function initUI() {
  initModeToggle();
  initRecordingUI();
  initScreenshotUI();
  initScheduleUI();
}

// ── Mode toggle ────────────────────────────────────────────────────────────
function initModeToggle() {
  const modeBtns         = document.querySelectorAll('.mode-btn');
  const videoOptions     = document.getElementById('video-options');
  const screenshotOptions = document.getElementById('screenshot-options');
  const scheduleOptions  = document.getElementById('schedule-options');

  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      modeBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const mode = btn.dataset.mode;
      videoOptions.hidden      = mode !== 'video';
      screenshotOptions.hidden = mode !== 'screenshot';
      scheduleOptions.hidden   = mode !== 'schedule';
      if (mode === 'schedule') refreshUpcomingList();
    });
  });
}

// ── Video recording UI ─────────────────────────────────────────────────────
function initRecordingUI() {
  const micToggle      = document.getElementById('mic-toggle');
  const camToggle      = document.getElementById('cam-toggle');
  const sysAudioToggle = document.getElementById('sys-audio-toggle');
  const micDevice      = document.getElementById('mic-device');
  const camDevice      = document.getElementById('cam-device');
  const startBtn       = document.getElementById('start-btn');

  chrome.storage.local.get(
    ['source', 'mic', 'cam', 'sysAudio', 'micDeviceId', 'camDeviceId'],
    (prefs) => {
      if (prefs.source) {
        const r = document.querySelector(`input[name="source"][value="${prefs.source}"]`);
        if (r) r.checked = true;
      }
      if (typeof prefs.mic      === 'boolean') micToggle.checked      = prefs.mic;
      if (typeof prefs.cam      === 'boolean') camToggle.checked      = prefs.cam;
      if (typeof prefs.sysAudio === 'boolean') sysAudioToggle.checked = prefs.sysAudio;
      populateDevices(prefs.micDeviceId, prefs.camDeviceId);
    }
  );

  camDevice.disabled = !camToggle.checked;
  micDevice.disabled = !micToggle.checked;
  camToggle.addEventListener('change', () => { camDevice.disabled = !camToggle.checked; });
  micToggle.addEventListener('change', () => { micDevice.disabled = !micToggle.checked; });

  startBtn.addEventListener('click', async () => {
    const sourceEl = document.querySelector('input[name="source"]:checked') || document.querySelector('input[name="source"]');
    const source  = sourceEl ? sourceEl.value : 'screen';
    const options = {
      source,
      mic:         micToggle.checked,
      cam:         camToggle.checked,
      sysAudio:    sysAudioToggle.checked,
      micDeviceId: micDevice.value || null,
      camDeviceId: camDevice.value || null,
    };
    await chrome.storage.local.set(options);
    chrome.runtime.sendMessage({ type: 'START_RECORDING', options });
    window.close();
  });
}

async function populateDevices(savedMicId, savedCamId) {
  try {
    const tempStream = await navigator.mediaDevices
      .getUserMedia({ audio: true, video: true }).catch(() => null);
    const devices  = await navigator.mediaDevices.enumerateDevices();
    const micDevice = document.getElementById('mic-device');
    const camDevice = document.getElementById('cam-device');

    micDevice.innerHTML = '';
    devices.filter((d) => d.kind === 'audioinput').forEach((d, i) => {
      const o = document.createElement('option');
      o.value = d.deviceId; o.textContent = d.label || `Microphone ${i + 1}`;
      if (savedMicId && d.deviceId === savedMicId) o.selected = true;
      micDevice.appendChild(o);
    });

    camDevice.innerHTML = '';
    devices.filter((d) => d.kind === 'videoinput').forEach((d, i) => {
      const o = document.createElement('option');
      o.value = d.deviceId; o.textContent = d.label || `Camera ${i + 1}`;
      if (savedCamId && d.deviceId === savedCamId) o.selected = true;
      camDevice.appendChild(o);
    });

    if (tempStream) tempStream.getTracks().forEach((t) => t.stop());
  } catch (e) {
    console.warn('Could not enumerate devices', e);
  }
}

// ── Screenshot UI ──────────────────────────────────────────────────────────
function initScreenshotUI() {
  const captureBtn = document.getElementById('capture-btn');
  const ssHint     = document.getElementById('ss-hint');
  const hints = {
    'selected-area': 'Click Capture, then drag a rectangle on the page.',
    'visible':       'Captures exactly what is visible in the active tab.',
    'full-page':     'Scrolls and stitches the entire page — may take a few seconds.',
  };

  function updateHint() {
    const type = document.querySelector('input[name="ss-type"]:checked')?.value;
    ssHint.textContent = hints[type] || '';
  }

  document.querySelectorAll('input[name="ss-type"]').forEach((r) => {
    r.addEventListener('change', updateHint);
  });
  updateHint();

  captureBtn.addEventListener('click', async () => {
    const screenshotType = document.querySelector('input[name="ss-type"]:checked').value;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    chrome.runtime.sendMessage({ type: 'TAKE_SCREENSHOT', screenshotType, tabId: tab.id });
    window.close();
  });
}

// ── Auth helpers ───────────────────────────────────────────────────────────

function setSignInState(state) {
  if (state === 'loading') {
    signInBtn.disabled = true;
    signInBtn.innerHTML = 'Signing in&hellip;';
  } else {
    signInBtn.disabled = false;
    signInBtn.innerHTML = `
      <svg viewBox="0 0 24 24" width="18" height="18" xmlns="http://www.w3.org/2000/svg">
        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/>
        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
      </svg>
      Continue with Google`;
  }
}

function showAuthError(msg) {
  authError.textContent = msg;
  authError.hidden = false;
}

function friendlyAuthError(raw) {
  if (!raw) return 'Sign-in failed. Please try again.';
  if (raw.includes('bad client id') || raw.includes('REPLACE_WITH'))
    return 'OAuth not configured: replace REPLACE_WITH_YOUR_GOOGLE_OAUTH_CLIENT_ID in manifest.json with your real Google OAuth client ID.';
  if (raw.includes('not allowed') || raw.includes('access_denied'))
    return "Access denied. Add this extension's ID as an authorised origin in your Google Cloud OAuth client.";
  if (raw.includes('did not approve') || raw.includes('cancelled') || raw.includes('canceled'))
    return 'Sign-in was cancelled. Please try again.';
  return raw;
}

// ── Schedule UI ───────────────────────────────────────────────────────────
function initScheduleUI() {
  const urlInput   = document.getElementById('sched-url');
  const whenInput  = document.getElementById('sched-when');
  const micToggle  = document.getElementById('sched-mic');
  const scheduleBtn = document.getElementById('schedule-btn');
  const errorEl    = document.getElementById('sched-error');

  // Default the datetime picker to "now + 5 minutes" so it's a valid future time
  const def = new Date(Date.now() + 5 * 60 * 1000);
  whenInput.value = toLocalDatetimeString(def);
  whenInput.min   = toLocalDatetimeString(new Date(Date.now() + 60 * 1000));

  scheduleBtn.addEventListener('click', async () => {
    errorEl.hidden = true;

    const url = urlInput.value.trim();
    const whenStr = whenInput.value;
    if (!url) return showScheduleError('Please enter a meeting URL.');
    if (!/^https?:\/\//i.test(url)) return showScheduleError('URL must start with http:// or https://');
    if (!whenStr) return showScheduleError('Please pick a start time.');

    const whenMs = new Date(whenStr).getTime();
    if (!isFinite(whenMs)) return showScheduleError('Invalid date/time.');
    if (whenMs < Date.now() + 30 * 1000) return showScheduleError('Pick a time at least 30 seconds in the future.');

    const id = 'sched-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const schedule = {
      id,
      url,
      whenMs,
      mic: micToggle.checked,
      createdAt: Date.now(),
    };

    const { schedules = {} } = await chrome.storage.local.get('schedules');
    schedules[id] = schedule;
    await chrome.storage.local.set({ schedules });

    chrome.alarms.create(id, { when: whenMs });

    // Reset form and refresh list
    urlInput.value = '';
    whenInput.value = toLocalDatetimeString(new Date(Date.now() + 5 * 60 * 1000));
    await refreshUpcomingList();

    // Quick confirmation flash on the button
    const orig = scheduleBtn.innerHTML;
    scheduleBtn.innerHTML = 'Scheduled ✓';
    scheduleBtn.disabled = true;
    setTimeout(() => { scheduleBtn.innerHTML = orig; scheduleBtn.disabled = false; }, 1400);
  });

  function showScheduleError(msg) {
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }
}

async function refreshUpcomingList() {
  const listEl = document.getElementById('upcoming-list');
  if (!listEl) return;

  const { schedules = {} } = await chrome.storage.local.get('schedules');
  const now = Date.now();
  const upcoming = Object.values(schedules)
    .filter((s) => s.whenMs > now)
    .sort((a, b) => a.whenMs - b.whenMs);

  if (upcoming.length === 0) {
    listEl.innerHTML = '<li class="upcoming-empty">No scheduled recordings.</li>';
    return;
  }

  listEl.innerHTML = '';
  upcoming.forEach((s) => {
    const li = document.createElement('li');
    const meta = document.createElement('div');
    meta.className = 'upcoming-meta';
    const urlSpan = document.createElement('span');
    urlSpan.className = 'url';
    urlSpan.textContent = shortenUrl(s.url);
    urlSpan.title = s.url;
    const timeSpan = document.createElement('span');
    timeSpan.className = 'time';
    timeSpan.textContent = formatScheduleTime(new Date(s.whenMs));
    meta.appendChild(urlSpan);
    meta.appendChild(timeSpan);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'upcoming-cancel';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', async () => {
      chrome.alarms.clear(s.id);
      const { schedules: store = {} } = await chrome.storage.local.get('schedules');
      delete store[s.id];
      await chrome.storage.local.set({ schedules: store });
      refreshUpcomingList();
    });

    li.appendChild(meta);
    li.appendChild(cancelBtn);
    listEl.appendChild(li);
  });
}

function toLocalDatetimeString(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatScheduleTime(d) {
  const sameDay = (a, b) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth()   === b.getMonth() &&
    a.getDate()    === b.getDate();
  const now = new Date();
  const tomorrow = new Date(now); tomorrow.setDate(tomorrow.getDate() + 1);
  const timeStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay(d, now))      return `Today at ${timeStr}`;
  if (sameDay(d, tomorrow)) return `Tomorrow at ${timeStr}`;
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function shortenUrl(url) {
  try {
    const u = new URL(url);
    let s = u.host + u.pathname;
    if (s.length > 38) s = s.slice(0, 36) + '…';
    return s;
  } catch {
    return url.length > 38 ? url.slice(0, 36) + '…' : url;
  }
}
