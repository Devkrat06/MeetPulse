/**
 * offscreen.js
 *
 * Runs inside an offscreen document (hidden DOM window).
 * Captures tab audio + microphone, mixes them, records with MediaRecorder,
 * and uploads the final audio blob to the backend when stopped.
 *
 * CRITICAL: Always sends offscreen-upload-complete back to background.js
 * so the service worker can open the dashboard with the real meetingId.
 */

const BACKEND_URL = 'http://localhost:5000';
const MIME_TYPE = 'audio/webm;codecs=opus';

let mediaRecorder = null;
let audioChunks = [];
let audioContext = null;
let streams = [];

// ---- Message handler ----

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === 'offscreen-start-recording') {
    startRecording(message.streamId)
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'offscreen-stop-recording') {
    stopRecording()
      .then((result) => sendResponse(result))
      .catch((err) => {
        console.error('[Offscreen] stopRecording failed:', err);
        // STILL send upload-complete so background isn't stuck waiting
        sendUploadComplete(null);
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }
});

// ---- Start recording ----

async function startRecording(streamId) {
  console.log('[Offscreen] Starting recording, streamId:', streamId);

  const tabStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });
  streams.push(tabStream);

  // Log track info for debugging
  tabStream.getAudioTracks().forEach((t) => {
    console.log('[Offscreen] Tab audio track:', t.label, t.readyState);
    t.onended = () => console.warn('[Offscreen] Tab audio track ended');
  });

  let micStream = null;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    streams.push(micStream);
  } catch (e) {
    console.warn('[Offscreen] Mic access denied, recording tab audio only:', e);
  }

  // Mix streams — downsample to 16kHz (optimal for speech-to-text, 3x smaller than 48kHz)
  audioContext = new AudioContext({ sampleRate: 16000 });
  await audioContext.resume(); // Required: Chrome suspends AudioContext until user gesture
  console.log('[Offscreen] AudioContext state:', audioContext.state);
  const destination = audioContext.createMediaStreamDestination();

  const tabSource = audioContext.createMediaStreamSource(tabStream);
  tabSource.connect(destination);
  tabSource.connect(audioContext.destination); // user still hears the meeting

  if (micStream) {
    const micSource = audioContext.createMediaStreamSource(micStream);
    micSource.connect(destination);
  }

  const mixedStream = destination.stream;
  streams.push(mixedStream);

  // Record — opus codec at 32kbps for speech-optimized, compact output
  audioChunks = [];
  mediaRecorder = new MediaRecorder(mixedStream, {
    mimeType: MIME_TYPE,
    audioBitsPerSecond: 32000,
  });

  mediaRecorder.ondataavailable = (e) => {
    console.log('[Offscreen] Data chunk:', e.data.size, 'bytes');
    if (e.data.size > 0) audioChunks.push(e.data);
  };

  mediaRecorder.onerror = (e) => {
    console.error('[Offscreen] MediaRecorder error:', e.error);
  };

  mediaRecorder.start(1000);
  console.log('[Offscreen] Recording started');
}

// ---- Stop recording and upload ----

async function stopRecording() {
  if (!mediaRecorder || mediaRecorder.state === 'inactive') {
    console.warn('[Offscreen] No active recording to stop');
    sendUploadComplete(null);
    return { success: false, meetingId: null, error: 'No active recording' };
  }

  console.log('[Offscreen] Stopping recording...');

  // Stop recorder and wait for final data chunk
  await new Promise((resolve) => {
    mediaRecorder.onstop = resolve;
    mediaRecorder.stop();
  });

  const audioBlob = new Blob(audioChunks, { type: MIME_TYPE });
  console.log('[Offscreen] Audio blob size:', audioBlob.size, 'bytes');

  if (audioBlob.size === 0) {
    console.warn('[Offscreen] Empty audio, skipping upload');
    cleanup();
    sendUploadComplete(null);
    return { success: false, meetingId: null, error: 'Empty audio' };
  }

  // Upload to backend
  const meetingId = await uploadAudio(audioBlob);

  cleanup();

  // CRITICAL: Always send the meetingId back to background
  sendUploadComplete(meetingId);

  return { success: true, meetingId };
}

// ---- Upload audio to backend ----

async function uploadAudio(audioBlob) {
  const timestamp = new Date().toISOString();
  const filename = `meeting-${Date.now()}.webm`;

  let meetingUrl = 'unknown';
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs[0]) meetingUrl = tabs[0].url || 'unknown';
  } catch (e) { /* ignore */ }

  const formData = new FormData();
  formData.append('audio', audioBlob, filename);
  formData.append('meetingUrl', meetingUrl);
  formData.append('meetingTitle', `Meeting recorded ${timestamp}`);

  console.log('[Offscreen] Uploading to', `${BACKEND_URL}/api/upload-audio`);

  try {
    const response = await fetch(`${BACKEND_URL}/api/upload-audio`, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Server responded ${response.status}: ${text}`);
    }

    const result = await response.json();
    console.log('[Offscreen] Upload response:', result);

    if (result.meetingId) {
      console.log('[Offscreen] Got meetingId:', result.meetingId);
      return result.meetingId;
    } else {
      console.warn('[Offscreen] Response missing meetingId:', result);
      return null;
    }
  } catch (err) {
    console.error('[Offscreen] Upload failed:', err);
    return null;
  }
}

// ---- Send meetingId back to background ----

function sendUploadComplete(meetingId) {
  console.log('[Offscreen] Sending offscreen-upload-complete, meetingId:', meetingId);
  try {
    chrome.runtime.sendMessage({
      action: 'offscreen-upload-complete',
      meetingId: meetingId || null,
    });
  } catch (e) {
    console.error('[Offscreen] Failed to send upload-complete:', e);
  }
}

// ---- Cleanup ----

function cleanup() {
  streams.forEach((s) => {
    s.getTracks().forEach((t) => t.stop());
  });
  streams = [];

  if (audioContext) {
    audioContext.close().catch(() => {});
    audioContext = null;
  }

  mediaRecorder = null;
  audioChunks = [];
  console.log('[Offscreen] Cleanup complete');
}
