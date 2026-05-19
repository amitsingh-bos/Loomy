// Content script — injected by background.js for "selected area" screenshots.
// Draws a drag-selection overlay on the current page, then messages the selection
// rectangle back to the background service worker.
(function () {
  if (document.getElementById('loomy-ss-overlay')) return; // guard against double-inject

  const overlay = document.createElement('div');
  overlay.id = 'loomy-ss-overlay';
  Object.assign(overlay.style, {
    position:   'fixed',
    inset:      '0',
    zIndex:     '2147483647',
    cursor:     'crosshair',
    background: 'rgba(0,0,0,0.35)',
  });

  const box = document.createElement('div');
  Object.assign(box.style, {
    position:   'absolute',
    border:     '2px solid #e11d48',
    background: 'rgba(225,29,72,0.08)',
    display:    'none',
    pointerEvents: 'none',
  });
  overlay.appendChild(box);

  const hint = document.createElement('div');
  Object.assign(hint.style, {
    position:    'fixed',
    top:         '50%',
    left:        '50%',
    transform:   'translate(-50%,-50%)',
    background:  'rgba(0,0,0,0.72)',
    color:       '#fff',
    padding:     '10px 18px',
    borderRadius:'8px',
    fontFamily:  '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
    fontSize:    '13px',
    pointerEvents:'none',
    userSelect:  'none',
  });
  hint.textContent = 'Drag to select area  •  Esc to cancel';
  overlay.appendChild(hint);
  document.body.appendChild(overlay);

  let startX = 0, startY = 0, dragging = false;

  overlay.addEventListener('mousedown', (e) => {
    e.preventDefault();
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    hint.style.display = 'none';
    box.style.display  = 'block';
    updateBox(e.clientX, e.clientY);
  });

  overlay.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    updateBox(e.clientX, e.clientY);
  });

  overlay.addEventListener('mouseup', (e) => {
    if (!dragging) return;
    dragging = false;

    const rect = getRect(e.clientX, e.clientY);
    cleanup();

    if (rect.width < 8 || rect.height < 8) {
      chrome.runtime.sendMessage({ type: 'SCREENSHOT_SELECTION', cancelled: true });
      return;
    }
    chrome.runtime.sendMessage({ type: 'SCREENSHOT_SELECTION', rect });
  });

  document.addEventListener('keydown', function esc(e) {
    if (e.key === 'Escape') {
      cleanup();
      chrome.runtime.sendMessage({ type: 'SCREENSHOT_SELECTION', cancelled: true });
      document.removeEventListener('keydown', esc);
    }
  });

  function updateBox(x, y) {
    const r = getRect(x, y);
    box.style.left   = r.x + 'px';
    box.style.top    = r.y + 'px';
    box.style.width  = r.width + 'px';
    box.style.height = r.height + 'px';
  }

  function getRect(x, y) {
    return {
      x:      Math.min(x, startX),
      y:      Math.min(y, startY),
      width:  Math.abs(x - startX),
      height: Math.abs(y - startY),
    };
  }

  function cleanup() {
    overlay.remove();
  }
}());
