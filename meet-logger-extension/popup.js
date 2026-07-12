/**
 * popup.js
 *
 * Extension popup controller.
 * - Toggle recording (start/stop) via background service worker
 * - Manual file upload fallback (direct to backend)
 * - Recording timer display
 * - Backend health check on open
 *
 * IMPORTANT: The popup does NOT write isRecording to storage.
 * Background is the single source of truth for recording state.
 * Popup only reads storage to restore UI on reopen.
 */

const BACKEND_URL = 'http://localhost:5000';

const toggleBtn = document.getElementById('toggleBtn');
const statusEl = document.getElementById('status');
const dotEl = document.getElementById('statusDot');
const timerEl = document.getElementById('timer');
const dividerEl = document.getElementById('divider');
const uploadSection = document.getElementById('uploadSection');
const fileInput = document.getElementById('fileInput');
const backendDot = document.getElementById('backendDot');
const backendStatus = document.getElementById('backendStatus');

let isRecording = false;
let timerInterval = null;
let timerSeconds = 0;

// ---- Init ----

document.addEventListener('DOMContentLoaded', async () => {
  checkBackend();

  // Restore UI state from storage (background is the source of truth)
  try {
    const data = await chrome.storage.local.get(['isRecording', 'recordingStartedAt']);
    if (data.isRecording) {
      setRecordingUI();
      if (data.recordingStartedAt) {
        timerSeconds = Math.floor((Date.now() - data.recordingStartedAt) / 1000);
        updateTimerDisplay();
        startTimer();
      }
    }
  } catch (e) {
    console.error('[Popup] Failed to read storage:', e);
  }

  toggleBtn.addEventListener('click', handleToggle);
  fileInput.addEventListener('change', handleFileUpload);
});

// ---- Toggle recording ----

async function handleToggle() {
  if (!isRecording) {
    await startRecording();
  } else {
    await stopRecording();
  }
}

async function startRecording() {
  setStatus('Starting...', '');
  toggleBtn.disabled = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab || !tab.id) {
      setStatus('No active tab found', 'error');
      toggleBtn.disabled = false;
      return;
    }

    if (!tab.url || !tab.url.includes('meet.google.com')) {
      setStatus('Open a Google Meet tab first', 'error');
      toggleBtn.disabled = false;
      return;
    }

    // Background handles setting isRecording: true in storage
    const response = await chrome.runtime.sendMessage({
      action: 'start-recording',
      tabId: tab.id,
    });

    if (response && response.success) {
      // Background already set isRecording: true, just update local UI
      isRecording = true;
      timerSeconds = 0;
      setRecordingUI();
      startTimer();
    } else {
      setStatus(response?.error || 'Failed to start', 'error');
      toggleBtn.disabled = false;
    }
  } catch (e) {
    console.error('[Popup] start error:', e);
    setStatus('Error: ' + e.message, 'error');
    toggleBtn.disabled = false;
  }
}

async function stopRecording() {
  setStatus('Stopping & uploading...', '');
  toggleBtn.disabled = true;
  stopTimer();

  try {
    // Send stop command to background — do NOT touch storage here
    // Background is the single source of truth for isRecording state
    const response = await chrome.runtime.sendMessage({ action: 'stop-recording' });

    isRecording = false;
    setStoppedUI();

    if (response && response.meetingId) {
      setStatus('Recording saved! Opening dashboard...', 'success');
    } else {
      setStatus('Recording stopped.', '');
    }
  } catch (e) {
    console.error('[Popup] stop error:', e);
    isRecording = false;
    setStoppedUI();
    setStatus('Stopped (upload may have failed)', 'error');
  }
}

// ---- Manual file upload ----

async function handleFileUpload() {
  const file = fileInput.files[0];
  if (!file) return;

  setStatus('Uploading file...', '');
  toggleBtn.disabled = true;
  uploadSection.classList.remove('visible');
  dividerEl.style.display = 'none';

  try {
    const formData = new FormData();
    formData.append('audio', file, file.name);
    formData.append('meetingUrl', 'manual-upload');
    formData.append('meetingTitle', file.name.replace(/\.[^.]+$/, ''));

    const response = await fetch(`${BACKEND_URL}/api/upload-audio`, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Server ${response.status}: ${text}`);
    }

    const result = await response.json();
    setStatus(`Uploaded! Processing... ID: ${result.meetingId}`, 'success');

    if (result.meetingId) {
      chrome.tabs.create({ url: `${BACKEND_URL}/index.html?id=${result.meetingId}` });
    }
  } catch (e) {
    console.error('[Popup] Upload failed:', e);
    setStatus('Upload failed: ' + e.message, 'error');
  } finally {
    toggleBtn.disabled = false;
    fileInput.value = '';
  }
}

// ---- Timer ----

function startTimer() {
  stopTimer();
  timerInterval = setInterval(() => {
    timerSeconds++;
    updateTimerDisplay();
  }, 1000);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function updateTimerDisplay() {
  const m = Math.floor(timerSeconds / 60).toString().padStart(2, '0');
  const s = (timerSeconds % 60).toString().padStart(2, '0');
  timerEl.textContent = `${m}:${s}`;
}

// ---- UI state helpers ----

function setRecordingUI() {
  isRecording = true;
  toggleBtn.textContent = '\u23F9\uFE0F Stop & Save';
  toggleBtn.className = 'btn stop';
  toggleBtn.disabled = false;
  dotEl.classList.add('live');
  timerEl.classList.add('visible');
  dividerEl.style.display = 'none';
  uploadSection.classList.remove('visible');
  setStatus('Recording this tab + mic...', '');
}

function setStoppedUI() {
  isRecording = false;
  toggleBtn.textContent = '\u{1F3A4} Start Recording';
  toggleBtn.className = 'btn start';
  toggleBtn.disabled = false;
  dotEl.classList.remove('live');
  timerEl.classList.remove('visible');
  dividerEl.style.display = 'flex';
  uploadSection.classList.add('visible');
}

function setStatus(text, type) {
  statusEl.textContent = text;
  statusEl.className = 'status' + (type ? ' ' + type : '');
}

async function checkBackend() {
  try {
    const res = await fetch(`${BACKEND_URL}/api/health`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      backendDot.className = 'backend-dot ok';
      backendStatus.textContent = 'Backend connected';
    } else {
      throw new Error('not ok');
    }
  } catch {
    backendDot.className = 'backend-dot err';
    backendStatus.textContent = 'Backend offline';
  }
}
