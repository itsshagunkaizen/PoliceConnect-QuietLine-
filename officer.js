const API_BASE = window.POLICECONNECT_API_BASE || '/api';

let officerToken = sessionStorage.getItem('policeconnect_officer_token');
let officerProfile = null;
let sessions = [];
let activeSessionId = null;
let socket = null;

const $ = (id) => document.getElementById(id);

const sessionList = $('session-list');
const sessionCount = $('session-count');
const officerName = $('officer-name');
const officerRole = $('officer-role');
const officerAvatar = $('officer-avatar');

const conversationTitle = $('conversation-title');
const conversationMeta = $('conversation-meta');
const chatBody = $('officer-chat-body');

const messageInput = $('officer-message-input');
const sendButton = $('officer-send-button');
const closeSessionButton = $('close-session-button');
const voiceRequestButton = $('voice-request-button');
const logoutButton = $('logout-button');
const toast = $('toast');

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('is-visible');

  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    toast.classList.remove('is-visible');
  }, 3000);
}

async function apiRequest(path, options = {}) {
  const headers = {
    ...(options.headers || {})
  };

  if (officerToken) {
    headers.Authorization = `Bearer ${officerToken}`;
  }

  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers
  });

  let data = null;

  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    if (response.status === 401) {
      logout(false);
    }

    throw new Error(
      data?.error?.message ||
      data?.message ||
      `Request failed with status ${response.status}`
    );
  }

  return data;
}

function getInitials(name = 'Officer') {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0])
    .join('')
    .toUpperCase();
}

function formatTime(value) {
  if (!value) return '';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatDateTime(value) {
  if (!value) return '';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return date.toLocaleString([], {
    dateStyle: 'medium',
    timeStyle: 'short'
  });
}

function getSessionLabel(session, index) {
  return session.reference ||
    session.session_reference ||
    `Citizen Session ${index + 1}`;
}

function renderSessions() {
  sessionList.innerHTML = '';

  sessionCount.textContent = `${sessions.length} OPEN`;

  if (!sessions.length) {
    sessionList.innerHTML = `
      <div class="session-empty">
        No open citizen sessions are currently assigned to you.
      </div>
    `;
    return;
  }

  sessions.forEach((session, index) => {
    const button = document.createElement('button');

    button.type = 'button';
    button.className = 'session-card';

    if (session.id === activeSessionId) {
      button.classList.add('active');
    }

    const createdAt =
      session.created_at ||
      session.createdAt;

    const expiresAt =
      session.expires_at ||
      session.expiresAt;

    button.innerHTML = `
      <div class="session-card-top">
        <span class="session-label">
          ${escapeHtml(getSessionLabel(session, index))}
        </span>

        <span class="session-status">
          ${escapeHtml(session.status || 'OPEN')}
        </span>
      </div>

      <div class="session-meta">
        Opened ${escapeHtml(formatDateTime(createdAt) || 'recently')}
        ${expiresAt ? `<br>Expires ${escapeHtml(formatDateTime(expiresAt))}` : ''}
      </div>
    `;

    button.addEventListener('click', () => {
      selectSession(session.id);
    });

    sessionList.appendChild(button);
  });
}

function renderPlaceholder(message) {
  chatBody.innerHTML = `
    <div class="chat-placeholder">
      ${escapeHtml(message)}
    </div>
  `;
}

function renderMessages(messages = []) {
  chatBody.innerHTML = '';

  if (!messages.length) {
    renderPlaceholder('No messages have been exchanged in this session yet.');
    return;
  }

  messages.forEach(message => {
    appendMessage(message);
  });

  scrollChatToBottom();
}

function appendMessage(message) {
  if (!message) return;

  const senderType = String(
    message.sender_type ||
    message.senderType ||
    ''
  ).toUpperCase();

  const isOfficer = senderType === 'OFFICER';

  const wrapper = document.createElement('div');

  wrapper.className = isOfficer
    ? 'officer-message'
    : 'citizen-message';

  const type = document.createElement('span');
  type.className = 'message-type';
  type.textContent = isOfficer ? 'You' : 'Citizen';

    const body = document.createElement('div');

  if (message.attachment) {
    const attachment = message.attachment;

    const attachmentBox = document.createElement('div');
    attachmentBox.style.display = 'flex';
    attachmentBox.style.flexDirection = 'column';
    attachmentBox.style.gap = '8px';

    const fileName = document.createElement('div');
    fileName.textContent =
      attachment.originalFilename || 'Citizen attachment';

    fileName.style.fontWeight = '600';
    fileName.style.wordBreak = 'break-word';

    const status = document.createElement('div');
    status.textContent =
      attachment.scanStatus === 'CLEAN'
        ? 'Security scan passed ✓'
        : `Security status: ${attachment.scanStatus || 'PENDING'}`;

    status.style.fontSize = '10px';
    status.style.color = 'var(--muted)';

    attachmentBox.appendChild(fileName);
    attachmentBox.appendChild(status);

    if (
      attachment.scanStatus === 'CLEAN' &&
      attachment.storageStatus === 'STORED'
    ) {
      const openButton = document.createElement('button');

      openButton.type = 'button';
      openButton.textContent = 'Open attachment';

      openButton.style.border = '1px solid var(--line)';
      openButton.style.background = 'var(--cream)';
      openButton.style.color = 'var(--ink)';
      openButton.style.padding = '7px 10px';
      openButton.style.fontSize = '10px';
      openButton.style.cursor = 'pointer';
      openButton.style.width = 'fit-content';

      openButton.addEventListener('click', async () => {
        openButton.disabled = true;
        openButton.textContent = 'Opening...';

        try {
          const response = await fetch(
            `${API_BASE}/officer/attachments/${encodeURIComponent(attachment.id)}`,
            {
              headers: {
                Authorization: `Bearer ${officerToken}`
              }
            }
          );

          if (!response.ok) {
            let errorMessage = `Unable to open attachment (${response.status})`;

            try {
              const data = await response.json();
              errorMessage = data?.error || data?.message || errorMessage;
            } catch {}

            throw new Error(errorMessage);
          }

          const blob = await response.blob();
          const url = URL.createObjectURL(blob);

          window.open(url, '_blank', 'noopener,noreferrer');

          setTimeout(() => {
            URL.revokeObjectURL(url);
          }, 60_000);

        } catch (error) {
          showToast(error.message || 'Unable to open attachment.');
        } finally {
          openButton.disabled = false;
          openButton.textContent = 'Open attachment';
        }
      });

      attachmentBox.appendChild(openButton);
    }

    body.appendChild(attachmentBox);

  } else if (message.body) {
    body.textContent = message.body;

  } else if (message.message_type === 'SYSTEM_EVENT') {
    body.textContent = 'System event';

  } else if (message.message_type) {
    body.textContent = `[${message.message_type}]`;

  } else {
    body.textContent = 'Message';
  }

  const time = document.createElement('span');
  time.className = 'message-time';
  time.textContent = formatTime(
    message.created_at ||
    message.createdAt
  );

  wrapper.appendChild(type);
  wrapper.appendChild(body);
  wrapper.appendChild(time);

  chatBody.appendChild(wrapper);
}

function scrollChatToBottom() {
  chatBody.scrollTop = chatBody.scrollHeight;
}

async function selectSession(sessionId) {
  const session = sessions.find(item => item.id === sessionId);

  if (!session) {
    showToast('Session could not be found.');
    return;
  }

  activeSessionId = sessionId;

renderSessions();

if (socket?.connected) {
  socket.emit(
    'join-session',
    activeSessionId,
    (result) => {
      if (!result?.ok) {
        console.warn(
          'Officer could not join selected session:',
          result?.error
        );

        showToast(
          result?.error ||
          'Could not join this citizen session.'
        );
      }
    }
  );
}

  conversationTitle.textContent =
    getSessionLabel(session, sessions.indexOf(session));

  conversationMeta.textContent =
    `Session ${session.id}`;

  messageInput.disabled = false;
  sendButton.disabled = false;
  closeSessionButton.disabled = false;
  voiceRequestButton.disabled = false;

  renderPlaceholder('Loading conversation...');

  try {
    const response = await apiRequest(
      `/officer/sessions/${encodeURIComponent(sessionId)}/messages`
    );

    renderMessages(response.messages || []);
  } catch (error) {
    renderPlaceholder(`Unable to load conversation: ${error.message}`);
    showToast(error.message);
  }
}

async function loadSessions() {
  try {
    const response = await apiRequest('/officer/sessions');

    sessions = response.sessions || [];

    renderSessions();

    if (activeSessionId) {
      const stillExists = sessions.some(
        session => session.id === activeSessionId
      );

      if (!stillExists) {
        resetConversation();
      }
    }
  } catch (error) {
    sessionList.innerHTML = `
      <div class="session-empty">
        Unable to load sessions.<br><br>
        ${escapeHtml(error.message)}
      </div>
    `;

    showToast(error.message);
  }
}

async function sendMessage() {
  const body = messageInput.value.trim();

  if (!activeSessionId || !body) {
    return;
  }

  sendButton.disabled = true;

  try {
    const response = await apiRequest(
      `/officer/sessions/${encodeURIComponent(activeSessionId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          type: 'TEXT',
          body
        })
      }
    );

    messageInput.value = '';

    if (response.message) {
      appendMessage(response.message);
      scrollChatToBottom();
    }
  } catch (error) {
    showToast(error.message);
  } finally {
    sendButton.disabled = false;
    messageInput.focus();
  }
}

async function closeActiveSession() {
  if (!activeSessionId) {
    return;
  }

  const sessionId = activeSessionId;

  const confirmed = window.confirm(
    'Close this citizen session? The conversation will no longer be active.'
  );

  if (!confirmed) {
    return;
  }

  closeSessionButton.disabled = true;

  try {
    await apiRequest(
      `/officer/sessions/${encodeURIComponent(sessionId)}/close`,
      {
        method: 'POST'
      }
    );

    showToast('Session closed.');

    activeSessionId = null;
    resetConversation();

    await loadSessions();
  } catch (error) {
    showToast(error.message);
    closeSessionButton.disabled = false;
  }
}

async function requestVoiceConnection() {
  if (!activeSessionId) {
    return;
  }

  voiceRequestButton.disabled = true;

  try {
    const response = await apiRequest(
      `/officer/sessions/${encodeURIComponent(activeSessionId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          type: 'VOICE_REQUEST',
          body: 'Officer requested a voice connection.'
        })
      }
    );

    if (response.message) {
      appendMessage(response.message);
      scrollChatToBottom();
    }

    showToast('Voice connection request sent.');
  } catch (error) {
    showToast(error.message);
  } finally {
    voiceRequestButton.disabled = false;
  }
}

function resetConversation() {
  conversationTitle.textContent = 'Select a conversation';

  conversationMeta.textContent =
    'Choose an active citizen session from the inbox.';

  renderPlaceholder(
    'No conversation selected.<br>Select an open citizen session to view its messages.'
  );

  messageInput.value = '';
  messageInput.disabled = true;
  sendButton.disabled = true;
  closeSessionButton.disabled = true;
  voiceRequestButton.disabled = true;

  renderSessions();
}

function connectSocket() {
  if (!officerToken || typeof io !== 'function') {
    return;
  }

  socket = io({
    auth: {
      officerToken
    }
  });

  socket.on('connect', async () => {
  console.log('PoliceConnect officer realtime connected.');

  if (!activeSessionId) {
    return;
  }

  socket.emit(
    'join-session',
    activeSessionId,
    (result) => {
      if (!result?.ok) {
        console.warn(
          'Officer could not join session:',
          result?.error
        );

        showToast(
          result?.error ||
          'Could not join the citizen session.'
        );

        return;
      }

      console.log(
        'Officer joined realtime session:',
        activeSessionId
      );
    }
  );
});

  socket.on('connect_error', error => {
    console.warn(
      'Officer realtime connection failed:',
      error.message
    );
  });

  socket.on('message:new', message => {
    if (!message || !message.sessionId) {
      return;
    }

    if (message.sessionId !== activeSessionId) {
      loadSessions();
      return;
    }

    appendMessage(message);
    scrollChatToBottom();
  });


    socket.on(
    'attachment:scan-status',
    async (payload) => {

      if (
        !payload ||
        !payload.attachmentId
      ) {
        return;
      }

      const status =
        String(
          payload.status || ''
        ).toUpperCase();

      /*
       * The server emits this event to the
       * secure session room after scanning.
       *
       * Reload the active conversation so
       * the officer sees the authoritative
       * database status and open button.
       */
      if (
        activeSessionId
      ) {

        try {

          await selectSession(
            activeSessionId
          );

        } catch (error) {

          console.error(
            'Failed to refresh attachment scan status:',
            error
          );
        }
      }

      if (
        status === 'CLEAN'
      ) {

        showToast(
          'Attachment security scan passed.'
        );

      } else if (
        status === 'INFECTED'
      ) {

        showToast(
          'Attachment blocked: a security threat was detected.'
        );

      } else if (
        status === 'REJECTED'
      ) {

        showToast(
          'Attachment rejected by the security scanner.'
        );

      } else if (
        status === 'ERROR'
      ) {

        showToast(
          'Attachment security scanning failed.'
        );
      }
    }
  );

    socket.on(
    'call:request',
    async (data) => {

      if (
        !data ||
        !data.sessionId
      ) {
        return;
      }

      const incomingSessionId =
        data.sessionId;

      const accepted =
        window.confirm(
          'The citizen is requesting a voice connection. Accept?'
        );

      if (!accepted) {

        socket.emit(
          'call:reject',
          {
            sessionId:
              incomingSessionId
          }
        );

        return;
      }

      activeSessionId =
        incomingSessionId;

      socket.emit(
        'call:accept',
        {
          sessionId:
            incomingSessionId
        },
        (result) => {

          if (!result?.ok) {
            showToast(
              result?.error ||
              'Could not accept the voice call.'
            );

            return;
          }

          showToast(
            'Voice call accepted.'
          );
        }
      );

      await createOfficerVoiceConnection(
        incomingSessionId
      );
    }
  );


  socket.on(
    'webrtc:offer',
    async (data) => {

      if (
        !data ||
        data.sessionId !==
          activeSessionId ||
        !data.offer
      ) {
        return;
      }

      await handleOfficerVoiceOffer(
        data.sessionId,
        data.offer
      );
    }
  );


  socket.on(
    'webrtc:ice-candidate',
    async (data) => {

      if (
        !data ||
        data.sessionId !==
          activeSessionId ||
        !data.candidate
      ) {
        return;
      }

      await handleOfficerIceCandidate(
        data.candidate
      );
    }
  );


  socket.on(
    'call:end',
    (data) => {

      if (
        !data ||
        data.sessionId !==
          activeSessionId
      ) {
        return;
      }

      stopOfficerVoiceCall();

      showToast(
        'Voice call ended by the citizen.'
      );
    }
  );

  socket.on('session:updated', () => {
    loadSessions();
  });

  socket.on('disconnect', () => {
    console.log('PoliceConnect officer realtime disconnected.');
  });
}

/* ============================================================
   OFFICER WEBRTC — PHASE 1 VOICE
   ============================================================ */

let officerPeerConnection = null;
let officerAudioStream = null;
let officerRemoteAudio = null;

let officerRemoteDescriptionReady = false;
let officerPendingIceCandidates = [];

async function createOfficerVoiceConnection(
  sessionId
) {

  if (officerPeerConnection) {
    return officerPeerConnection;
  }

  officerPeerConnection =
    new RTCPeerConnection({
      iceServers: [
        {
          urls:
            'stun:stun.l.google.com:19302'
        }
      ]
    });


  officerPeerConnection.onicecandidate =
    (event) => {

      if (
        !event.candidate ||
        !socket
      ) {
        return;
      }

      socket.emit(
        'webrtc:ice-candidate',
        {
          sessionId,
          candidate:
            event.candidate
        }
      );
    };


  officerPeerConnection.ontrack =
    (event) => {

      if (!officerRemoteAudio) {

        officerRemoteAudio =
          document.createElement(
            'audio'
          );

        officerRemoteAudio.autoplay =
          true;

        officerRemoteAudio.playsInline =
          true;

        officerRemoteAudio.setAttribute(
          'aria-hidden',
          'true'
        );

        document.body.appendChild(
          officerRemoteAudio
        );
      }

      officerRemoteAudio.srcObject =
        event.streams[0];
    };


  officerPeerConnection
    .onconnectionstatechange = () => {

      console.log(
        'Officer WebRTC state:',
        officerPeerConnection
          .connectionState
      );

      if (
        officerPeerConnection
          .connectionState ===
        'connected'
      ) {
        showToast(
          'Voice connection established.'
        );
      }
    };


  officerAudioStream =
    await navigator.mediaDevices
      .getUserMedia({
        audio: true,
        video: false
      });


  officerAudioStream
    .getTracks()
    .forEach(
      (track) => {

        officerPeerConnection.addTrack(
          track,
          officerAudioStream
        );
      }
    );


  return officerPeerConnection;
}


async function handleOfficerVoiceOffer(
  sessionId,
  offer
) {
  try {

    const connection =
      await createOfficerVoiceConnection(
        sessionId
      );

    await connection.setRemoteDescription(
      new RTCSessionDescription(
        offer
      )
    );

    officerRemoteDescriptionReady = true;

    /*
     * ICE candidates may arrive before the
     * remote description. Add them now.
     */
    if (
      officerPendingIceCandidates.length > 0
    ) {

      const pendingCandidates = [
        ...officerPendingIceCandidates
      ];

      officerPendingIceCandidates = [];

      for (
        const candidate of pendingCandidates
      ) {

        try {

          await connection.addIceCandidate(
            new RTCIceCandidate(candidate)
          );

        } catch (error) {

          console.error(
            'Queued officer ICE candidate failed:',
            error
          );

        }
      }
    }

    const answer =
      await connection.createAnswer();

    await connection.setLocalDescription(
      answer
    );

    socket.emit(
      'webrtc:answer',
      {
        sessionId,
        answer
      }
    );

  } catch (error) {

    console.error(
      'Officer WebRTC answer failed:',
      error
    );

    showToast(
      'Could not establish the voice connection.'
    );

    stopOfficerVoiceCall();
  }
}

async function handleOfficerIceCandidate(
  candidate
) {

  if (!candidate) {
    return;
  }

  /*
   * The remote offer may not have been applied yet.
   * Queue ICE candidates until the remote description
   * is ready.
   */
  if (
    !officerPeerConnection ||
    !officerRemoteDescriptionReady
  ) {

    officerPendingIceCandidates.push(
      candidate
    );

    return;
  }

  try {

    await officerPeerConnection.addIceCandidate(
      new RTCIceCandidate(candidate)
    );

  } catch (error) {

    console.error(
      'Officer ICE candidate failed:',
      error
    );
  }
}

function stopOfficerVoiceCall() {

  if (officerAudioStream) {

    officerAudioStream
      .getTracks()
      .forEach(
        (track) => track.stop()
      );

    officerAudioStream = null;
  }

  if (officerPeerConnection) {

    officerPeerConnection.close();

    officerPeerConnection = null;
  }

  if (officerRemoteAudio) {

    officerRemoteAudio.srcObject = null;

    officerRemoteAudio.remove();

    officerRemoteAudio = null;
  }

  officerRemoteDescriptionReady = false;
  officerPendingIceCandidates = [];
}

async function loadOfficerProfile() {
  /*
   * The officer login response already contains the officer profile.
   * We keep it in sessionStorage so refreshing the dashboard does not
   * require another login as long as the token remains available.
   */

  const storedProfile =
    sessionStorage.getItem('policeconnect_officer_profile');

  if (storedProfile) {
    try {
      officerProfile = JSON.parse(storedProfile);
    } catch {
      officerProfile = null;
    }
  }

  if (!officerProfile) {
    showLoginRequired();
    return false;
  }

  officerName.textContent =
    officerProfile.name || 'Officer';

  officerRole.textContent =
    officerProfile.role || 'Authorized officer';

  officerAvatar.textContent =
    getInitials(officerProfile.name);

  return true;
}

function showLoginRequired() {
  document.body.innerHTML = `
    <main style="
      min-height:100vh;
      display:grid;
      place-items:center;
      padding:30px;
      font-family:'DM Sans',sans-serif;
      background:#f4f2ec;
      color:#172a2a;
      text-align:center;
    ">
      <div>
        <h1 style="
          font-family:'Space Grotesk',sans-serif;
          font-size:42px;
          margin-bottom:12px;
        ">
          Officer sign-in required
        </h1>

        <p style="
          color:#71807c;
          font-size:14px;
          margin-bottom:25px;
        ">
          Please sign in through the PoliceConnect officer login.
        </p>

        <button
          onclick="window.location.href='/officer-login.html'"
          style="
            border:0;
            padding:14px 22px;
            background:#172a2a;
            color:white;
            font-weight:700;
            cursor:pointer;
          "
        >
          Go to officer login
        </button>
      </div>
    </main>
  `;
}

function logout(showMessage = true) {
  if (socket) {
    socket.disconnect();
    socket = null;
  }

  sessionStorage.removeItem('policeconnect_officer_token');
  sessionStorage.removeItem('policeconnect_officer_profile');

  officerToken = null;
  officerProfile = null;

  if (showMessage) {
    showToast('Signed out.');
  }

  window.location.href = '/officer-login.html';
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

messageInput.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});

sendButton.addEventListener('click', sendMessage);

closeSessionButton.addEventListener(
  'click',
  closeActiveSession
);

voiceRequestButton.addEventListener(
  'click',
  requestVoiceConnection
);

logoutButton.addEventListener(
  'click',
  () => logout(true)
);

async function init() {
  if (!officerToken) {
    showLoginRequired();
    return;
  }

  const profileLoaded = await loadOfficerProfile();

  if (!profileLoaded) {
    return;
  }

  connectSocket();
  await loadSessions();
}

init();