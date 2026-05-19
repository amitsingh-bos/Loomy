(async () => {
  const content = document.getElementById('content');

  // Read the recording the recorder window persisted before it closed
  let rec;
  try {
    rec = await readFromIDB();
  } catch (err) {
    showEmpty(`Could not read recording from storage: ${err.message}`);
    return;
  }

  if (!rec || !rec.blob) {
    showEmpty('No recording found. Start a new one from the extension popup.');
    return;
  }

  // Patch the EBML Duration field so the video element shows the correct length.
  // fixWebmDuration is provided by fix-webm-duration.js loaded before this script.
  let fixedBlob;
  try {
    fixedBlob = await fixWebmDuration(rec.blob, rec.durationMs);
  } catch (e) {
    console.warn('Duration patch failed, using raw blob', e);
    fixedBlob = rec.blob;
  }

  // Create the object URL in *this* tab so it lives as long as the tab does.
  const url      = URL.createObjectURL(fixedBlob);
  const sizeMb   = (rec.size / (1024 * 1024)).toFixed(2);
  const duration = formatDuration(rec.durationMs || 0);

  content.innerHTML = `
    <div class="meta">${duration} · ${sizeMb} MB · WebM</div>
    <video id="player" controls autoplay></video>
    <div class="actions">
      <button class="primary" id="download">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
        Download
      </button>
      <button class="drive" id="drive">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 013.49 12 19.79 19.79 0 01.46 3.37 2 2 0 012.44 1.2h3a2 2 0 012 1.72 12.84 12.84 0 00.7 2.81 2 2 0 01-.45 2.11L6.5 8.5a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45 12.84 12.84 0 002.81.7A2 2 0 0122 14.92z"></path>
        </svg>
        Save to Drive
      </button>
      <button class="ghost" id="new">New recording</button>
      <button class="ghost" id="discard">Discard</button>
    </div>
    <p id="drive-error" class="drive-error" hidden></p>`;

  document.getElementById('player').src = url;

  // ── Download via <a download> — no service worker involved ───────────────
  document.getElementById('download').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href     = url;
    a.download = rec.filename || 'loomy-recording.webm';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  });

  // ── Save to Google Drive ──────────────────────────────────────────────────
  const driveBtn   = document.getElementById('drive');
  const driveError = document.getElementById('drive-error');
  let driveFileUrl = null; // set after a successful upload

  driveBtn.addEventListener('click', async () => {
    // Second click after a successful upload → open the Drive file
    if (driveFileUrl) {
      window.open(driveFileUrl, '_blank');
      return;
    }

    driveBtn.disabled = true;
    driveBtn.textContent = 'Uploading…';
    driveError.hidden = true;

    try {
      // Try to get a cached token first; if none, show the Google sign-in dialog
      let token = await getAuthToken(false);
      if (!token) token = await getAuthToken(true);
      if (!token) throw new Error('Sign in to Google to save to Drive.');

      const file = await uploadToDrive(fixedBlob, rec.filename, token);
      driveFileUrl = file.webViewLink;

      driveBtn.textContent = 'Saved to Drive ↗';
      driveBtn.classList.remove('drive');
      driveBtn.classList.add('drive-success');
      driveBtn.disabled = false;
    } catch (err) {
      driveError.textContent = err.message;
      driveError.hidden = false;
      driveBtn.textContent = 'Save to Drive';
      driveBtn.disabled = false;
    }
  });

  // ── Other actions ─────────────────────────────────────────────────────────
  document.getElementById('new').addEventListener('click', () => window.close());

  document.getElementById('discard').addEventListener('click', async () => {
    if (!confirm('Discard this recording?')) return;
    URL.revokeObjectURL(url);
    await clearIDB();
    window.close();
  });

  window.addEventListener('beforeunload', () => URL.revokeObjectURL(url));

  function formatDuration(ms) {
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `${h}h ${m}m ${s}s`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  }

  function showEmpty(msg) {
    content.innerHTML = `
      <div class="empty">
        <h2>No recording found</h2>
        <p>${msg}</p>
      </div>`;
  }
})();

// ── IndexedDB helpers (same DB / store / key as recorder.js) ─────────────────

function readFromIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('loomy', 1);
    req.onupgradeneeded = (e) => e.target.result.createObjectStore('recordings');
    req.onsuccess = (e) => {
      const db  = e.target.result;
      const get = db.transaction('recordings', 'readonly')
                    .objectStore('recordings')
                    .get('last');
      get.onsuccess = () => { db.close(); resolve(get.result); };
      get.onerror   = () => { db.close(); reject(get.error); };
    };
    req.onerror = () => reject(req.error);
  });
}

function clearIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('loomy', 1);
    req.onupgradeneeded = (e) => e.target.result.createObjectStore('recordings');
    req.onsuccess = (e) => {
      const db = e.target.result;
      const tx = db.transaction('recordings', 'readwrite');
      tx.objectStore('recordings').delete('last');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror    = () => { db.close(); reject(tx.error); };
    };
    req.onerror = () => reject(req.error);
  });
}
