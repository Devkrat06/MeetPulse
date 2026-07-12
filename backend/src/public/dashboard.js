/**
 * dashboard.js
 *
 * Client-side logic for the Meet Logger dashboard.
 * Fetches meetings from the backend API and renders detail views.
 */

const API_BASE = '/api';

const meetingListEl = document.getElementById('meetingList');
const mainPanelEl = document.getElementById('mainPanel');

let currentMeetingId = null;
let refreshInterval = null;

// ---- Init ----

document.addEventListener('DOMContentLoaded', async () => {
  await loadMeetingList();

  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');

  // Validate the ID — reject placeholder strings
  if (id && id.length > 0 && id !== 'undefined' && id !== 'null' && id !== '<meetingId>') {
    console.log('[Dashboard] Auto-selecting meeting from URL:', id);
    selectMeeting(id);
  } else if (id) {
    console.warn('[Dashboard] Invalid meeting ID in URL:', id);
    mainPanelEl.innerHTML = `
      <div class="empty-state">
        <p style="color:#dc2626;font-size:14px;">Invalid meeting ID</p>
        <p style="color:#9ca3af;font-size:12px;margin-top:4px;">Received: "${escapeHtml(id)}"</p>
      </div>`;
  }
});

// ---- Sidebar ----

async function loadMeetingList() {
  try {
    const res = await fetch(`${API_BASE}/meetings`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const meetings = data.meetings || [];

    if (meetings.length === 0) {
      meetingListEl.innerHTML = '<li style="padding:20px;text-align:center;color:#9ca3af;font-size:13px;">No meetings yet.</li>';
      return;
    }

    meetingListEl.innerHTML = meetings.map((m) => {
      const date = m.createdAt ? new Date(m.createdAt).toLocaleString() : '';
      const statusClass = `status-${m.status}`;
      return `
        <li data-id="${m.id}">
          <div class="meeting-title">${escapeHtml(m.title || m.url || 'Untitled Meeting')}</div>
          <div class="meeting-date">${date}</div>
          <span class="meeting-status ${statusClass}">${m.status}</span>
        </li>
      `;
    }).join('');

    meetingListEl.querySelectorAll('li[data-id]').forEach((li) => {
      li.addEventListener('click', () => selectMeeting(li.dataset.id));
    });

    if (currentMeetingId) {
      const active = meetingListEl.querySelector(`li[data-id="${currentMeetingId}"]`);
      if (active) active.classList.add('active');
    }
  } catch (e) {
    console.error('[Dashboard] Failed to load meetings:', e);
    meetingListEl.innerHTML = '<li style="padding:20px;text-align:center;color:#dc2626;font-size:13px;">Failed to load meetings.</li>';
  }
}

// ---- Select a meeting ----

async function selectMeeting(id) {
  if (!id || id === 'undefined' || id === 'null') {
    console.warn('[Dashboard] Ignoring invalid id:', id);
    return;
  }

  currentMeetingId = id;

  meetingListEl.querySelectorAll('li').forEach((li) => {
    li.classList.toggle('active', li.dataset.id === id);
  });

  if (refreshInterval) {
    clearInterval(refreshInterval);
    refreshInterval = null;
  }

  mainPanelEl.innerHTML = '<div class="empty-state"><div class="spinner"></div><p style="margin-top:12px">Loading meeting...</p></div>';

  try {
    const url = `${API_BASE}/meetings/${encodeURIComponent(id)}`;
    console.log('[Dashboard] Fetching:', url);
    const res = await fetch(url);
    const data = await res.json();
    console.log('[Dashboard] Response:', res.status, data);

    if (!res.ok) {
      mainPanelEl.innerHTML = `
        <div class="empty-state">
          <p style="color:#dc2626;font-size:16px;font-weight:600;margin-bottom:8px;">Meeting not found</p>
          <p style="color:#6b7280;font-size:12px;">ID: ${escapeHtml(id)}</p>
          <p style="color:#6b7280;font-size:12px;margin-top:4px;">${escapeHtml(data.error || 'Unknown error')}</p>
          <button onclick="selectMeeting('${escapeHtml(id)}')" style="margin-top:16px;padding:8px 16px;border:1px solid #d1d5db;border-radius:6px;background:#fff;cursor:pointer;font-size:13px;">Retry</button>
        </div>`;
      return;
    }

    renderMeeting(data.meeting);

    // Auto-refresh while processing
    if (data.meeting.status === 'processing' || data.meeting.status === 'pending') {
      refreshInterval = setInterval(async () => {
        try {
          const r = await fetch(`${API_BASE}/meetings/${encodeURIComponent(id)}`);
          const d = await r.json();
          if (r.ok && (d.meeting.status === 'completed' || d.meeting.status === 'failed')) {
            clearInterval(refreshInterval);
            refreshInterval = null;
            renderMeeting(d.meeting);
            await loadMeetingList();
          }
        } catch (_) { /* ignore */ }
      }, 3000);
    }
  } catch (e) {
    console.error('[Dashboard] Failed to load meeting:', e);
    mainPanelEl.innerHTML = `<div class="empty-state"><p style="color:#dc2626">Failed to load meeting details.</p><p style="color:#9ca3af;font-size:12px;margin-top:8px;">${escapeHtml(e.message)}</p></div>`;
  }
}

// ---- Render meeting detail ----

function renderMeeting(m) {
  const date = m.createdAt ? new Date(m.createdAt).toLocaleString() : 'Unknown';
  const duration = m.duration ? formatDuration(m.duration) : '--';
  const audioFile = m.audioPath ? extractFilename(m.audioPath) : null;
  const highlights = m.highlights || {};
  const actionItems = highlights.actionItems || [];
  const decisions = highlights.decisions || [];
  const importantTopics = highlights.importantTopics || [];
  const majorDiscussions = highlights.majorDiscussions || [];

  let processingBanner = '';
  if (m.status === 'processing' || m.status === 'pending') {
    processingBanner = `
      <div class="processing-banner">
        <div class="spinner"></div>
        <span>AI is still processing this recording. This view will auto-refresh.</span>
      </div>`;
  }

  let failedBanner = '';
  if (m.status === 'failed') {
    failedBanner = `
      <div class="processing-banner" style="background:#fee2e2;border-color:#fecaca;color:#991b1b;">
        <span>Processing failed. The audio file is available but AI analysis could not be completed.</span>
      </div>`;
  }

  mainPanelEl.innerHTML = `
    ${processingBanner}
    ${failedBanner}

    <div class="meeting-header">
      <h2>${escapeHtml(m.title || m.url || 'Untitled Meeting')}</h2>
      <div class="meeting-meta">
        <span>&#128197; ${date}</span>
        <span>&#9202; ${duration}</span>
        <span>&#128196; ${m.status}</span>
      </div>
    </div>

    ${audioFile ? `
    <div class="audio-section">
      <h3>&#127911; Recording</h3>
      <audio controls id="audioPlayer" src="/recordings/${escapeHtml(audioFile)}"></audio>
    </div>
    ` : ''}

    ${m.transcript ? `
    <div class="section">
      <h3>&#128220; Transcript <span class="badge">AI Generated</span></h3>
      <div class="transcript-box">${escapeHtml(m.transcript)}</div>
    </div>
    ` : ''}

    ${m.summary ? `
    <div class="section">
      <h3>&#128209; Summary <span class="badge">AI Generated</span></h3>
      <div class="summary-text">${escapeHtml(m.summary)}</div>
    </div>
    ` : ''}

    ${actionItems.length > 0 ? `
    <div class="section">
      <h3>&#9989; Action Items <span class="badge">${actionItems.length}</span></h3>
      ${actionItems.map((item) => `
        <div class="action-item">
          <div class="task">${escapeHtml(item.task)}</div>
          <div class="owner">Owner: ${escapeHtml(item.owner || 'Unassigned')}${item.deadline ? ` | Due: ${escapeHtml(item.deadline)}` : ''}</div>
        </div>
      `).join('')}
    </div>
    ` : ''}

    ${decisions.length > 0 ? `
    <div class="section">
      <h3>&#128269; Key Decisions <span class="badge">${decisions.length}</span></h3>
      ${decisions.map((d) => `
        <div class="decision-item">
          <div class="decision">${escapeHtml(d.decision)}</div>
          ${d.timestamp ? `<div class="time">${escapeHtml(d.timestamp)}</div>` : ''}
        </div>
      `).join('')}
    </div>
    ` : ''}

    ${importantTopics.length > 0 ? `
    <div class="section">
      <h3>&#128161; Important Topics <span class="badge">${importantTopics.length}</span></h3>
      <ul class="highlight-list">
        ${importantTopics.map((t) => `
          <li>
            <div class="topic">${escapeHtml(t.topic)}</div>
            <div class="detail">${escapeHtml(t.keyPoints?.join('; ') || '')}</div>
          </li>
        `).join('')}
      </ul>
    </div>
    ` : ''}

    ${majorDiscussions.length > 0 ? `
    <div class="section">
      <h3>&#128172; Major Discussions <span class="badge">${majorDiscussions.length}</span></h3>
      <ul class="highlight-list">
        ${majorDiscussions.map((d) => `
          <li>
            <div class="topic">${escapeHtml(d.topic)}</div>
            <div class="detail">${escapeHtml(d.outcome || '')}${d.participants?.length ? ` | Participants: ${escapeHtml(d.participants.join(', '))}` : ''}</div>
          </li>
        `).join('')}
      </ul>
    </div>
    ` : ''}
  `;
}

// ---- Helpers ----

function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function extractFilename(fullPath) {
  return fullPath.split(/[/\\]/).pop();
}

function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = String(str);
  return div.innerHTML;
}
