/**
 * background.js
 *
 * Service worker — the central coordinator.
 *
 * Flow:
 *   1. Popup sends start-recording → background gets tabCapture streamId,
 *      creates offscreen doc, tells it to start recording.
 *   2. Popup sends stop-recording → background tells offscreen to stop.
 *      Offscreen stops MediaRecorder, uploads audio to backend, sends back
 *      the meetingId via offscreen-upload-complete message.
 *   3. Background opens the dashboard tab with ?id=<meetingId>.
 *
 * Background is the SINGLE SOURCE OF TRUTH for isRecording state.
 * Popup never writes isRecording — it only reads it.
 */

const BACKEND_URL = 'http://localhost:5000';
const OFFSCREEN_DOC = 'offscreen.html';

// Promise resolved when offscreen signals upload complete
let _uploadResolve = null;

// ---- Offscreen document management ----

async function hasOffscreenDocument() {
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreen() {
  if (!(await hasOffscreenDocument())) {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_DOC,
      reasons: ['USER_MEDIA'],
      justification: 'Recording Google Meet audio via tabCapture and microphone',
    });
  }
}

async function closeOffscreen() {
  if (await hasOffscreenDocument()) {
    await chrome.offscreen.closeDocument();
  }
}

// ---- Message router ----

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'start-recording') {
    const tabId = message.tabId || sender.tab?.id;
    handleStart(tabId)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ success: false, error: e.message }));
    return true;
  }

  if (message.action === 'stop-recording') {
    handleStop()
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ success: false, error: e.message }));
    return true;
  }

  // Offscreen signals upload finished (with meetingId from backend)
  if (message.action === 'offscreen-upload-complete') {
    console.log('[BG] offscreen-upload-complete, meetingId:', message.meetingId);
    if (_uploadResolve) {
      _uploadResolve(message.meetingId);
      _uploadResolve = null;
    }
    return false;
  }
});

// ---- Start recording ----

async function handleStart(tabId) {
  if (!tabId) return { success: false, error: 'No active tab found' };

  const { isRecording } = await chrome.storage.local.get(['isRecording']);
  if (isRecording) return { success: false, error: 'Already recording' };

  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    await ensureOffscreen();
    await new Promise((r) => setTimeout(r, 300));

    chrome.runtime.sendMessage({ action: 'offscreen-start-recording', streamId });

    // Background is the single source of truth — set state here
    await chrome.storage.local.set({ isRecording: true, recordingStartedAt: Date.now() });
    console.log('[BG] Recording started for tab', tabId);
    return { success: true };
  } catch (err) {
    console.error('[BG] Start error:', err);
    // Clean up on failure
    await chrome.storage.local.set({ isRecording: false, recordingStartedAt: null });
    return { success: false, error: err.message };
  }
}

// ---- Stop recording ----

async function handleStop() {
  const { isRecording } = await chrome.storage.local.get(['isRecording']);
  if (!isRecording) {
    console.log('[BG] No recording active, nothing to stop');
    // Force cleanup in case offscreen is orphaned
    await closeOffscreen().catch(() => {});
    return { success: true, meetingId: null };
  }

  let meetingId = null;

  try {
    // Create a promise that resolves when offscreen signals upload complete
    const uploadPromise = new Promise((resolve) => {
      _uploadResolve = resolve;
    });

    // Tell offscreen to stop and upload
    console.log('[BG] Sending offscreen-stop-recording');
    chrome.runtime.sendMessage({ action: 'offscreen-stop-recording' });

    // Wait for upload complete OR timeout after 60s
    meetingId = await Promise.race([
      uploadPromise,
      new Promise((r) => setTimeout(r, 60000)).then(() => {
        console.warn('[BG] Upload timed out after 60s');
        return null;
      }),
    ]);

    console.log('[BG] Upload result, meetingId:', meetingId);
  } catch (err) {
    console.error('[BG] Stop error:', err);
  } finally {
    // Always reset state — background owns this
    await chrome.storage.local.set({ isRecording: false, recordingStartedAt: null });
    _uploadResolve = null;

    // Clean up offscreen doc (give it time to finish any in-flight upload)
    setTimeout(() => closeOffscreen().catch(() => {}), 3000);
  }

  // Open dashboard if we got a valid meetingId
  if (meetingId && typeof meetingId === 'string' && meetingId.length > 5) {
    try {
      await chrome.tabs.create({ url: `${BACKEND_URL}/index.html?id=${meetingId}` });
      console.log('[BG] Opened dashboard for meeting', meetingId);
    } catch (e) {
      console.error('[BG] Failed to open dashboard:', e);
    }
  } else {
    console.warn('[BG] No valid meetingId, dashboard not opened. meetingId:', meetingId);
  }

  return { success: true, meetingId };
}
