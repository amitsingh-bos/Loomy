// Recorder window — captures screen + audio, runs MediaRecorder
let mediaRecorder = null;
let chunks = [];
let startTime = 0;
let elapsed = 0;
let timerInterval = null;
let combinedStream = null;
let displayStream = null;
let micStream = null;
let camWindow = null;
let isPaused = false;

const statusEl = document.getElementById('status');
const errorEl = document.getElementById('error');
const timerEl = document.getElementById('timer');
const infoEl = document.getElementById('info');
const pauseBtn = document.getElementById('pause-btn');
const stopBtn = document.getElementById('stop-btn');
const cancelBtn = document.getElementById('cancel-btn');
const recDot = document.getElementById('rec-dot');

init();

async function init() {
  const { pendingRecording: opts } = await chrome.storage.local.get('pendingRecording');
  if (!opts) {
    showError('No recording options found.');
    return;
  }
  try {
    await startRecording(opts);
  } catch (err) {
    showError(err.message || 'Could not start recording.');
    console.error(err);
  }
}

async function startRecording(opts) {
  // 1. Get display (screen / window / tab) stream
  const displayConstraints = {
    video: {
      frameRate: { ideal: 30 },
    },
    audio: opts.sysAudio,
  };

  // displaySurface hint
  if (opts.source === 'screen') displayConstraints.video.displaySurface = 'monitor';
  if (opts.source === 'window') displayConstraints.video.displaySurface = 'window';
  if (opts.source === 'tab') displayConstraints.video.displaySurface = 'browser';

  displayStream = await navigator.mediaDevices.getDisplayMedia(displayConstraints);

  // 2. Get mic stream if requested
  if (opts.mic) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: opts.micDeviceId
          ? { deviceId: { exact: opts.micDeviceId } }
          : true,
        video: false,
      });
    } catch (e) {
      console.warn('Mic access failed, continuing without mic', e);
    }
  }

  // 3. Combine audio tracks
  const videoTracks = displayStream.getVideoTracks();
  const audioTracks = [];
  const audioCtx = new AudioContext();
  const destination = audioCtx.createMediaStreamDestination();
  let hasAudio = false;

  if (opts.sysAudio && displayStream.getAudioTracks().length > 0) {
    const sysSrc = audioCtx.createMediaStreamSource(
      new MediaStream(displayStream.getAudioTracks())
    );
    sysSrc.connect(destination);
    hasAudio = true;
  }
  if (micStream && micStream.getAudioTracks().length > 0) {
    const micSrc = audioCtx.createMediaStreamSource(micStream);
    micSrc.connect(destination);
    hasAudio = true;
  }

  if (hasAudio) {
    destination.stream.getAudioTracks().forEach((t) => audioTracks.push(t));
  }

  combinedStream = new MediaStream([...videoTracks, ...audioTracks]);

  // 4. Optional webcam overlay (separate small window — acquires its own stream)
  if (opts.cam) {
    openCameraWindow();
  }

  // 5. Set up MediaRecorder
  const mimeType = getSupportedMimeType();
  mediaRecorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: 3_000_000,
  });

  mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  mediaRecorder.onstop = onRecordingStopped;
  mediaRecorder.start(1000); // chunk every second

  // If user clicks Chrome's native "Stop sharing", stop the recording too
  displayStream.getVideoTracks()[0].addEventListener('ended', () => stopRecording());

  startTime = Date.now();
  startTimer();

  statusEl.textContent = 'Recording';
  infoEl.textContent = buildInfoLine(opts, hasAudio);
  pauseBtn.disabled = false;
  stopBtn.disabled = false;
}

function buildInfoLine(opts, hasAudio) {
  const parts = [];
  parts.push(opts.source === 'tab' ? 'Tab' : opts.source === 'window' ? 'Window' : 'Screen');
  if (opts.mic) parts.push('Mic');
  if (opts.sysAudio) parts.push('System audio');
  if (opts.cam) parts.push('Cam');
  if (!hasAudio) parts.push('(silent)');
  return parts.join(' · ');
}

function getSupportedMimeType() {
  const types = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm',
  ];
  for (const t of types) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return 'video/webm';
}

function startTimer() {
  const baseElapsed = elapsed;
  const baseStart = Date.now();
  timerInterval = setInterval(() => {
    elapsed = baseElapsed + (Date.now() - baseStart);
    timerEl.textContent = formatTime(elapsed);
  }, 200);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function formatTime(ms) {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

pauseBtn.addEventListener('click', () => {
  if (!mediaRecorder) return;
  if (isPaused) {
    mediaRecorder.resume();
    startTimer();
    pauseBtn.textContent = 'Pause';
    statusEl.textContent = 'Recording';
    recDot.style.animation = 'blink 1s infinite';
    isPaused = false;
  } else {
    mediaRecorder.pause();
    stopTimer();
    pauseBtn.textContent = 'Resume';
    statusEl.textContent = 'Paused';
    recDot.style.animation = 'none';
    recDot.style.opacity = '0.5';
    isPaused = true;
  }
});

stopBtn.addEventListener('click', () => stopRecording());
cancelBtn.addEventListener('click', () => cancelRecording());

function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
  stopTimer();
  closeStreams();
}

function cancelRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    chunks = [];
    mediaRecorder.onstop = null;
    mediaRecorder.stop();
  }
  stopTimer();
  closeStreams();
  closeCamera();
  window.close();
}

function closeStreams() {
  [displayStream, micStream].forEach((s) => {
    if (s) s.getTracks().forEach((t) => t.stop());
  });
}

function closeCamera() {
  if (camWindow && camWindow.id) {
    chrome.windows.remove(camWindow.id).catch(() => {});
  }
}

async function onRecordingStopped() {
  closeCamera();
  if (chunks.length === 0) {
    window.close();
    return;
  }
  const blob     = new Blob(chunks, { type: 'video/webm' });
  const filename = `loomy-${formatDate(new Date())}.webm`;

  // Write the raw blob bytes into IndexedDB before this window closes.
  // Blob URLs die with their owner window, so the preview tab reads from IDB instead.
  await writeToIDB({ blob, filename, durationMs: elapsed, size: blob.size });

  chrome.tabs.create({ url: chrome.runtime.getURL('preview.html') });
  window.close();
}

function writeToIDB(record) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('loomy', 1);
    req.onupgradeneeded = (e) => e.target.result.createObjectStore('recordings');
    req.onsuccess = (e) => {
      const db = e.target.result;
      const tx = db.transaction('recordings', 'readwrite');
      tx.objectStore('recordings').put(record, 'last');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror    = () => { db.close(); reject(tx.error); };
    };
    req.onerror = () => reject(req.error);
  });
}

function formatDate(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

function showError(msg) {
  errorEl.textContent = msg;
  errorEl.style.display = 'block';
  statusEl.textContent = 'Error';
  recDot.style.background = '#666';
  recDot.style.animation = 'none';
}

function openCameraWindow() {
  chrome.windows.create(
    {
      url: chrome.runtime.getURL('camera.html'),
      type: 'popup',
      width: 260,
      height: 200,
      top: 50,
      left: 50,
      focused: false,
    },
    (win) => {
      camWindow = win;
    }
  );
}

// Cleanup if window is closed unexpectedly
window.addEventListener('beforeunload', () => {
  closeStreams();
  closeCamera();
});
