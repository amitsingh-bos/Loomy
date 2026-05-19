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
}

// ── Mode toggle ────────────────────────────────────────────────────────────
function initModeToggle() {
  const modeBtns        = document.querySelectorAll('.mode-btn');
  const videoOptions    = document.getElementById('video-options');
  const screenshotOptions = document.getElementById('screenshot-options');

  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      modeBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const mode = btn.dataset.mode;
      videoOptions.hidden      = mode !== 'video';
      screenshotOptions.hidden = mode !== 'screenshot';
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
