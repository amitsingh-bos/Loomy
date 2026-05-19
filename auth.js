/**
 * auth.js — Google identity & Drive helpers shared by popup and preview.
 * Loaded via <script> in extension pages; exposes four globals:
 *   getAuthToken(interactive) → Promise<string|null>
 *   getUserInfo(token)         → Promise<{email, name, picture, ...}>
 *   revokeToken()              → Promise<void>
 *   uploadToDrive(blob, filename, token) → Promise<{id, name, webViewLink}>
 */

async function getAuthToken(interactive) {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive: !!interactive }, (token) => {
      if (chrome.runtime.lastError) {
        if (!interactive) {
          // A non-interactive miss just means no cached token — not an error.
          resolve(null);
        } else {
          // Surface the real reason so the UI can display it.
          reject(new Error(chrome.runtime.lastError.message));
        }
        return;
      }
      resolve(token || null);
    });
  });
}

async function getUserInfo(token) {
  const resp = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) throw new Error('Failed to fetch Google account info.');
  return resp.json(); // { id, email, name, picture, ... }
}

async function revokeToken() {
  const token = await getAuthToken(false);
  if (!token) return;
  await new Promise((resolve) => chrome.identity.removeCachedAuthToken({ token }, resolve));
  // Best-effort server-side revocation (no await — fire and forget)
  fetch(`https://oauth2.googleapis.com/revoke?token=${token}`).catch(() => {});
}

async function uploadToDrive(blob, filename, token, mimeType = 'video/webm') {
  // ── Step 1: open a resumable upload session ──────────────────────────────
  const initResp = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files' +
    '?uploadType=resumable&fields=id%2Cname%2CwebViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(blob.size),
      },
      body: JSON.stringify({ name: filename, mimeType }),
    }
  );

  if (!initResp.ok) {
    const { error } = await initResp.json().catch(() => ({}));
    throw new Error(error?.message || `Drive session error ${initResp.status}`);
  }

  const uploadUrl = initResp.headers.get('Location');
  if (!uploadUrl) throw new Error('Drive did not return an upload URL.');

  // ── Step 2: upload the file body in a single PUT ─────────────────────────
  // Auth is baked into the upload URL — no Authorization header needed here.
  const uploadResp = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': mimeType },
    body: blob,
  });

  if (!uploadResp.ok) {
    const { error } = await uploadResp.json().catch(() => ({}));
    throw new Error(error?.message || `Drive upload error ${uploadResp.status}`);
  }

  return uploadResp.json(); // { id, name, webViewLink }
}
