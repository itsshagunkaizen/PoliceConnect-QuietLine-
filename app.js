const API_BASE =
  window.POLICECONNECT_API_BASE || '/api';


/* ============================================================
   DOM REFERENCES
   ============================================================ */

const stateSelect =
  document.querySelector('#state-select');

const districtSelect =
  document.querySelector('#district-select');

const unitSelect =
  document.querySelector('#unit-select');

const jurisdictionSelect =
  document.querySelector('#jurisdiction-select');


const officerGrid =
  document.querySelector('#officer-grid');

const officerCount =
  document.querySelector('#officer-count');


const modal =
  document.querySelector('#chat-modal');

const chatBody =
  document.querySelector('#chat-body');

const chatInput =
  document.querySelector('#chat-input');

const toast =
  document.querySelector('#toast');


const findOfficersButton =
  document.querySelector('#find-officers');

const emergencyAcknowledgement =
  document.querySelector(
    '#emergency-acknowledgement'
  );


/* ============================================================
   APPLICATION STATE
   ============================================================ */

let activeOfficer = null;

let sessionId = null;

let sessionToken = null;

let socket = null;

let toastTimer = null;

let selectedJurisdiction = null;


/*
 * Attachment security status.
 *
 * Possible values:
 *
 * PENDING
 * SCANNING
 * CLEAN
 * INFECTED
 * REJECTED
 * ERROR
 */
const attachmentScanStates =
  new Map();


/* ============================================================
   API HELPERS
   ============================================================ */

function apiUrl(path) {
  return `${API_BASE}${path}`;
}


async function apiRequest(
  path,
  options = {}
) {

  const headers = {
    ...(options.body instanceof FormData
      ? {}
      : {
          'Content-Type':
            'application/json'
        }),

    ...(options.headers || {})
  };


  if (sessionToken) {
    headers.Authorization =
      `Bearer ${sessionToken}`;
  }


  const response =
    await fetch(
      apiUrl(path),
      {
        ...options,
        headers
      }
    );


  const data =
    await response
      .json()
      .catch(
        () => ({})
      );


  if (!response.ok) {

    throw new Error(
      data.error ||
      'The service is temporarily unavailable.'
    );
  }


  return data;
}


/* ============================================================
   SELECT HELPERS
   ============================================================ */

function setSelectOptions(
  select,
  options,
  placeholder
) {

  select.innerHTML = '';


  const placeholderOption =
    document.createElement(
      'option'
    );

  placeholderOption.value =
    '';

  placeholderOption.textContent =
    placeholder;


  select.appendChild(
    placeholderOption
  );


  options.forEach(
    (item) => {

      const option =
        document.createElement(
          'option'
        );

      option.value =
        item.id;

      option.textContent =
        item.name;


      select.appendChild(
        option
      );
    }
  );
}


function resetSelect(
  select,
  placeholder
) {

  select.innerHTML = '';


  const option =
    document.createElement(
      'option'
    );

  option.value =
    '';

  option.textContent =
    placeholder;


  select.appendChild(
    option
  );

  select.disabled =
    true;
}


/* ============================================================
   FIND OFFICERS BUTTON
   ============================================================ */

function updateFindButton() {

  findOfficersButton.disabled =
    !jurisdictionSelect.value ||
    !emergencyAcknowledgement.checked;
}


/* ============================================================
   LOAD STATES
   ============================================================ */

async function loadStates() {

  stateSelect.disabled =
    true;

  stateSelect.innerHTML =
    '<option value="">Loading states...</option>';


  try {

    const {
      states
    } =
      await apiRequest(
        '/states'
      );


    if (!states?.length) {

      throw new Error(
        'No service regions are configured.'
      );
    }


    setSelectOptions(
      stateSelect,
      states,
      'Select a state / UT'
    );


    stateSelect.disabled =
      false;

  } catch (error) {

    stateSelect.innerHTML =
      '<option value="">States unavailable</option>';

    renderUnavailable(
      error.message
    );
  }
}


/* ============================================================
   LOAD DISTRICTS
   ============================================================ */

async function loadDistricts() {

  const stateId =
    stateSelect.value;


  resetSelect(
    districtSelect,
    'Select a state first'
  );


  resetSelect(
    unitSelect,
    'Select a district first'
  );


  resetSelect(
    jurisdictionSelect,
    'Select a service unit first'
  );


  selectedJurisdiction =
    null;


  updateFindButton();


  if (!stateId) {

    clearOfficers();

    return;
  }


  districtSelect.disabled =
    true;

  districtSelect.innerHTML =
    '<option value="">Loading districts...</option>';


  try {

    const {
      districts
    } =
      await apiRequest(
        `/districts?stateId=${encodeURIComponent(
          stateId
        )}`
      );


    if (!districts?.length) {

      resetSelect(
        districtSelect,
        'No districts configured'
      );

      clearOfficers();

      return;
    }


    setSelectOptions(
      districtSelect,
      districts,
      'Select a district'
    );


    districtSelect.disabled =
      false;

  } catch (error) {

    resetSelect(
      districtSelect,
      'Districts unavailable'
    );

    renderUnavailable(
      error.message
    );
  }
}


/* ============================================================
   LOAD POLICE UNITS
   ============================================================ */

async function loadPoliceUnits() {

  const districtId =
    districtSelect.value;


  resetSelect(
    unitSelect,
    'Select a district first'
  );


  resetSelect(
    jurisdictionSelect,
    'Select a service unit first'
  );


  selectedJurisdiction =
    null;


  updateFindButton();


  if (!districtId) {

    clearOfficers();

    return;
  }


  unitSelect.disabled =
    true;

  unitSelect.innerHTML =
    '<option value="">Loading service units...</option>';


  try {

    const {
      policeUnits
    } =
      await apiRequest(
        `/police-units?districtId=${encodeURIComponent(
          districtId
        )}`
      );


    if (!policeUnits?.length) {

      resetSelect(
        unitSelect,
        'No service units configured'
      );

      clearOfficers();

      return;
    }


    setSelectOptions(
      unitSelect,
      policeUnits,
      'Select a police / service unit'
    );


    unitSelect.disabled =
      false;

  } catch (error) {

    resetSelect(
      unitSelect,
      'Service units unavailable'
    );

    renderUnavailable(
      error.message
    );
  }
}


/* ============================================================
   LOAD JURISDICTIONS
   ============================================================ */

async function loadJurisdictions() {

  const policeUnitId =
    unitSelect.value;


  resetSelect(
    jurisdictionSelect,
    'Select a service unit first'
  );


  selectedJurisdiction =
    null;


  updateFindButton();


  if (!policeUnitId) {

    clearOfficers();

    return;
  }


  jurisdictionSelect.disabled =
    true;

  jurisdictionSelect.innerHTML =
    '<option value="">Loading jurisdictions...</option>';


  try {

    const {
      jurisdictions
    } =
      await apiRequest(
        `/jurisdictions?policeUnitId=${encodeURIComponent(
          policeUnitId
        )}`
      );


    if (!jurisdictions?.length) {

      resetSelect(
        jurisdictionSelect,
        'No jurisdictions configured'
      );

      clearOfficers();

      return;
    }


    setSelectOptions(
      jurisdictionSelect,
      jurisdictions,
      'Select a jurisdiction'
    );


    jurisdictionSelect.disabled =
      false;

  } catch (error) {

    resetSelect(
      jurisdictionSelect,
      'Jurisdictions unavailable'
    );

    renderUnavailable(
      error.message
    );
  }
}


/* ============================================================
   LOAD OFFICERS
   ============================================================ */

async function loadOfficers() {

  const jurisdictionId =
    jurisdictionSelect.value;


  if (!jurisdictionId) {

    clearOfficers();

    updateFindButton();

    return;
  }


  selectedJurisdiction =
    jurisdictionSelect
      .options[
        jurisdictionSelect.selectedIndex
      ]
      ?.textContent ||
    'Selected jurisdiction';


  officerGrid.innerHTML = `
    <div class="data-state">

      <i
        data-lucide="loader-circle"
        class="spin"
      ></i>

      <p>
        Loading authorized responder data...
      </p>

    </div>
  `;


  officerCount.textContent =
    'Loading responder data...';


  lucide.createIcons();


  try {

    const {
      officers
    } =
      await apiRequest(
        `/officers?jurisdictionId=${encodeURIComponent(
          jurisdictionId
        )}`
      );


    renderOfficers(
      officers || []
    );

  } catch (error) {

    renderUnavailable(
      error.message
    );
  }
}


/* ============================================================
   RENDER OFFICERS
   ============================================================ */

function renderOfficers(
  officers
) {

  if (!officers.length) {

    officerCount.textContent =
      'No responders available';


    officerGrid.innerHTML = `
      <div class="data-state">

        <i
          data-lucide="user-round-x"
        ></i>

        <h3>
          No responder is available
        </h3>

        <p>
          No authorized responder is
          currently available for this
          jurisdiction.
        </p>

        <p>
          For immediate danger,
          call
          <a href="tel:112">
            112
          </a>.
        </p>

      </div>
    `;


    lucide.createIcons();

    return;
  }


  const onlineCount =
    officers.filter(
      (officer) =>
        officer.online
    ).length;


  officerCount.textContent =
    `${onlineCount} available responder${
      onlineCount === 1
        ? ''
        : 's'
    }`;


  officerGrid.innerHTML =
    officers
      .map(
        (officer) => {

          const initials =
            officer.name
              .split(/\s+/)
              .map(
                (part) =>
                  part[0]
              )
              .join('')
              .slice(0, 2)
              .toUpperCase();


          return `
            <article
              class="officer-card ${
                officer.online
                  ? ''
                  : 'is-away'
              }"
            >

              <div class="card-head">

                <div class="avatar">
                  ${escapeHtml(
                    initials
                  )}
                </div>


                <span
                  class="card-status ${
                    officer.online
                      ? ''
                      : 'offline'
                  }"
                >

                  <span
                    class="status-pulse"
                  ></span>

                  ${
                    officer.online
                      ? 'Available'
                      : 'Unavailable'
                  }

                </span>

              </div>


              <h3>
                ${escapeHtml(
                  officer.name
                )}
              </h3>


              <p class="officer-role">
                ${escapeHtml(
                  officer.role
                )}
              </p>


              <p class="demo-card-label">
                Synthetic development personnel
              </p>


              <div class="card-bottom">

                <span>
                  ${
                    officer.online
                      ? 'Platform communication'
                      : 'Currently unavailable'
                  }
                </span>


                <button
                  class="connect-button"
                  type="button"
                  ${
                    officer.online
                      ? ''
                      : 'disabled'
                  }
                  data-officer-id="${escapeHtml(
                    officer.id
                  )}"
                >

                  ${
                    officer.online
                      ? 'Start session'
                      : 'Unavailable'
                  }

                  ${
                    officer.online
                      ? `
                        <i
                          data-lucide="arrow-up-right"
                        ></i>
                      `
                      : ''
                  }

                </button>

              </div>

            </article>
          `;
        }
      )
      .join('');


  officerGrid
    .querySelectorAll(
      '.connect-button:not(:disabled)'
    )
    .forEach(
      (button) => {

        button.addEventListener(
          'click',
          () =>
            openChat(
              button.dataset
                .officerId
            )
        );
      }
    );


  lucide.createIcons();
}


/* ============================================================
   UNAVAILABLE STATE
   ============================================================ */

function renderUnavailable(
  message
) {

  officerCount.textContent =
    'Responder data unavailable';


  officerGrid.innerHTML = `
    <div class="data-state">

      <i
        data-lucide="database-zap"
      ></i>

      <h3>
        Responder data is unavailable
      </h3>

      <p>
        ${escapeHtml(message)}
      </p>

      <button
        class="primary-button retry-button"
        type="button"
      >

        Try again

        <i
          data-lucide="refresh-cw"
        ></i>

      </button>

    </div>
  `;


  officerGrid
    .querySelector(
      '.retry-button'
    )
    ?.addEventListener(
      'click',
      loadStates
    );


  lucide.createIcons();
}


/* ============================================================
   CLEAR OFFICERS
   ============================================================ */

function clearOfficers() {

  officerCount.textContent =
    'Select a jurisdiction';


  officerGrid.innerHTML = `
    <div class="data-state">

      <i
        data-lucide="map"
      ></i>

      <h3>
        Select your jurisdiction
      </h3>

      <p>
        Choose the location hierarchy
        above to see available responders.
      </p>

    </div>
  `;


  lucide.createIcons();
}


/* ============================================================
   OPEN CHAT / CREATE SESSION
   ============================================================ */

async function openChat(
  officerId
) {

  const jurisdictionId =
    jurisdictionSelect.value;


  if (!jurisdictionId) {

    showToast(
      'Select a jurisdiction first.'
    );

    return;
  }


  if (
    !emergencyAcknowledgement.checked
  ) {

    showToast(
      'Please acknowledge the emergency-service notice before starting a session.'
    );

    return;
  }


  /*
   * If an old session somehow exists
   * locally, close its socket before
   * creating another one.
   */
  disconnectSocket();


  try {

    const response =
      await apiRequest(
        '/sessions',
        {
          method:
            'POST',

          body:
            JSON.stringify({
              officerId,
              jurisdictionId,

              emergencyNoticeAcknowledged:
                emergencyAcknowledgement
                  .checked
            })
        }
      );

activeOfficer =
  response.session.officer;


    sessionId =
      response.session.id;


    sessionToken =
      response.session.accessToken;


    document
      .querySelector(
        '#modal-avatar'
      )
      .textContent =
      getInitials(
        activeOfficer.name
      );


    document
      .querySelector(
        '#chat-title'
      )
      .textContent =
      activeOfficer.name;


    document
      .querySelector(
        '#modal-area'
      )
      .textContent =
      selectedJurisdiction ||
      'Selected jurisdiction';


    chatBody.innerHTML =
      '';


    addSystemMessage(
      'Secure session started. You are communicating through the platform. Demo personnel shown here are synthetic and are not real police personnel.'
    );


    /*
     * Load existing history BEFORE
     * opening the realtime connection.
     */
    await loadMessageHistory();


    connectSocket();


    modal.classList.add(
      'is-open'
    );


    modal.setAttribute(
      'aria-hidden',
      'false'
    );


    document.body.style.overflow =
      'hidden';


    lucide.createIcons();


    setTimeout(
      () =>
        chatInput.focus(),
      180
    );

  } catch (error) {

    showToast(
      error.message
    );
  }
}


/* ============================================================
   MESSAGE HISTORY
   ============================================================ */

async function loadMessageHistory() {

  if (
    !sessionId ||
    !sessionToken
  ) {
    return;
  }


  try {

    const {
      messages
    } =
      await apiRequest(
        `/sessions/${sessionId}/messages`
      );


    if (!messages?.length) {

      addSystemMessage(
        'Hello. This secure session is ready. What is happening?'
      );

      return;
    }


    chatBody.innerHTML =
      '';


    messages.forEach(
      (message) => {

        renderIncomingMessage(
          message
        );
      }
    );


    scrollChatToBottom();

  } catch (error) {

    showToast(
      'Conversation history could not be loaded.'
    );
  }
}

/* ============================================================
   WEBRTC — VOICE CALL STATE
   ============================================================ */

let peerConnection = null;
let localAudioStream = null;
let remoteAudioElement = null;

let remoteDescriptionReady = false;
let pendingIceCandidates = [];

const rtcConfiguration = {
  iceServers: [
    {
      urls: 'stun:stun.l.google.com:19302'
    }
  ]
};
/* ============================================================
   SOCKET.IO CONNECTION
   ============================================================ */

function connectSocket() {

  disconnectSocket();


  if (
    !sessionId ||
    !sessionToken
  ) {
    return;
  }


  socket = io({
    auth: {
      sessionToken
    }
  });

async function startVoiceCall() {

  if (
    !socket ||
    !socket.connected ||
    !sessionId
  ) {
    showToast(
      'Secure realtime connection is not available.'
    );
    return;
  }

  try {

    showToast(
      'Requesting voice connection...'
    );

    const endButton =
  document.querySelector(
    '#end-voice-call'
  );

if (endButton) {
  endButton.hidden = false;
}

    socket.emit(
      'call:request',
      {
        sessionId
      },
      (result) => {

        if (!result?.ok) {
          showToast(
            result?.error ||
            'Voice call request failed.'
          );
        }
      }
    );

  } catch (error) {

    console.error(
      'Voice call request failed:',
      error
    );

    showToast(
      'Could not start the voice call.'
    );
  }
}

window.startVoiceCall = startVoiceCall;

async function createVoicePeerConnection() {

  if (peerConnection) {
    return peerConnection;
  }

  peerConnection =
    new RTCPeerConnection(
      rtcConfiguration
    );


  peerConnection.onicecandidate =
    (event) => {

      if (
        !event.candidate ||
        !socket ||
        !sessionId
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


  peerConnection.ontrack =
    (event) => {

      if (!remoteAudioElement) {

        remoteAudioElement =
          document.createElement(
            'audio'
          );

        remoteAudioElement.autoplay =
          true;

        remoteAudioElement.playsInline =
          true;

        remoteAudioElement.setAttribute(
          'aria-hidden',
          'true'
        );

        document.body.appendChild(
          remoteAudioElement
        );
      }

      remoteAudioElement.srcObject =
        event.streams[0];
    };


  peerConnection.onconnectionstatechange =
    () => {

      const state =
        peerConnection.connectionState;

      console.log(
        'WebRTC connection state:',
        state
      );

      if (state === 'connected') {

        showToast(
          'Voice connection established.'
        );
      }

      if (
        state === 'failed' ||
        state === 'disconnected'
      ) {

        showToast(
          'Voice connection was interrupted.'
        );
      }
    };


  localAudioStream =
    await navigator.mediaDevices.getUserMedia(
      {
        audio: true,
        video: false
      }
    );


  localAudioStream
    .getTracks()
    .forEach(
      (track) => {

        peerConnection.addTrack(
          track,
          localAudioStream
        );
      }
    );


  return peerConnection;
}


async function createVoiceOffer() {

  try {

    const connection =
      await createVoicePeerConnection();


    const offer =
      await connection.createOffer();


    await connection.setLocalDescription(
      offer
    );


    socket.emit(
      'webrtc:offer',
      {
        sessionId,
        offer
      }
    );

  } catch (error) {

    console.error(
      'WebRTC offer failed:',
      error
    );

    showToast(
      'Could not start the voice connection.'
    );

    stopVoiceCall();
  }
}


async function handleVoiceAnswer(
  answer
) {

  if (!peerConnection) {
    return;
  }

  try {

    await peerConnection.setRemoteDescription(
      new RTCSessionDescription(
        answer
      )
    );

    remoteDescriptionReady = true;

    /*
     * Add any ICE candidates that arrived
     * before the officer's answer.
     */
    if (
      pendingIceCandidates.length > 0
    ) {

      const pendingCandidates = [
        ...pendingIceCandidates
      ];

      pendingIceCandidates = [];

      for (
        const candidate of pendingCandidates
      ) {

        try {

          await peerConnection.addIceCandidate(
            new RTCIceCandidate(candidate)
          );

        } catch (error) {

          console.error(
            'Queued ICE candidate failed:',
            error
          );

        }
      }
    }

  } catch (error) {

    console.error(
      'WebRTC answer failed:',
      error
    );

    showToast(
      'Could not complete the voice connection.'
    );

    stopVoiceCall();
  }
}


async function handleIceCandidate(
  candidate
) {

  if (!candidate) {
    return;
  }

  /*
   * The officer's answer may not have been
   * applied yet. Queue ICE candidates until
   * the remote description is ready.
   */
  if (
    !peerConnection ||
    !remoteDescriptionReady
  ) {

    pendingIceCandidates.push(
      candidate
    );

    return;
  }

  try {

    await peerConnection.addIceCandidate(
      new RTCIceCandidate(candidate)
    );

  } catch (error) {

    console.error(
      'ICE candidate failed:',
      error
    );
  }
}


function stopVoiceCall() {

  /*
   * Stop every microphone track we directly own.
   */
  if (localAudioStream) {

    localAudioStream
      .getTracks()
      .forEach((track) => {
        track.stop();
      });

    localAudioStream = null;
  }


  /*
   * Also stop every outgoing WebRTC sender track.
   * This protects against cases where the stream
   * reference is no longer available.
   */
  if (peerConnection) {

    peerConnection
      .getSenders()
      .forEach((sender) => {

        if (sender.track) {
          sender.track.stop();
        }

      });

    peerConnection.onicecandidate = null;
    peerConnection.ontrack = null;

    peerConnection.close();

    peerConnection = null;
  }


  /*
   * Reset ICE state.
   */
  remoteDescriptionReady = false;
  pendingIceCandidates = [];


  /*
   * Remove remote audio element.
   */
  if (remoteAudioElement) {

    remoteAudioElement.pause();

    remoteAudioElement.srcObject = null;

    remoteAudioElement.remove();

    remoteAudioElement = null;
  }


  /*
   * Force-hide the End Call button.
   */
  const endButton =
    document.querySelector(
      '#end-voice-call'
    );

  if (endButton) {

    endButton.hidden = true;

    endButton.style.display = 'none';
  }
}


/* ==========================================================
   SOCKET CONNECTED
   ========================================================== */
socket.on(
  'connect',
  () => {

    socket.emit(
      'join-session',
      sessionId,
      (result) => {

        if (!result?.ok) {

          showToast(
            'The secure session could not be joined.'
          );

          return;
        }

        showToast(
          'Secure realtime connection established.'
        );
      }
    );
  }
);


/* ==========================================================
   NEW MESSAGE
   ========================================================== */

  socket.on(
    'message:new',
    (message) => {

      if (
        !message ||
        message.sessionId !==
          sessionId
      ) {
        return;
      }


      renderIncomingMessage(
        message
      );
    }
  );

    socket.on(
    'call:accept',
    async (data) => {

      if (
        !data ||
        data.sessionId !== sessionId
      ) {
        return;
      }

      showToast(
        'Officer accepted the voice call.'
      );

      await createVoiceOffer();
    }
  );


  socket.on(
    'call:reject',
    (data) => {

      if (
        !data ||
        data.sessionId !== sessionId
      ) {
        return;
      }

      showToast(
        'Officer declined the voice call.'
      );

      stopVoiceCall();
    }
  );


  socket.on(
    'webrtc:answer',
    async (data) => {

      if (
        !data ||
        data.sessionId !== sessionId ||
        !data.answer
      ) {
        return;
      }

      await handleVoiceAnswer(
        data.answer
      );
    }
  );


  socket.on(
    'webrtc:ice-candidate',
    async (data) => {

      if (
        !data ||
        data.sessionId !== sessionId ||
        !data.candidate
      ) {
        return;
      }

      await handleIceCandidate(
        data.candidate
      );
    }
  );


  socket.on(
    'call:end',
    (data) => {

      if (
        !data ||
        data.sessionId !== sessionId
      ) {
        return;
      }

      stopVoiceCall();

      showToast(
        'Voice call ended.'
      );
    }
  );


  /* ==========================================================
     ATTACHMENT SCAN STATUS
     ========================================================== */

  socket.on(
    'attachment:scan-status',
    (payload) => {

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


      attachmentScanStates.set(
        payload.attachmentId,
        status
      );


      updateAttachmentScanUI(
        payload.attachmentId,
        status,
        payload.reason || null
      );


      if (
        status === 'CLEAN'
      ) {

        showToast(
          'Attachment security scan passed.'
        );
      }


      if (
        status === 'INFECTED'
      ) {

        showToast(
          'Attachment blocked: a security threat was detected.'
        );
      }


      if (
        status === 'REJECTED'
      ) {

        showToast(
          'Attachment rejected by the security scanner.'
        );
      }


      if (
        status === 'ERROR'
      ) {

        showToast(
          'Attachment security scanning failed.'
        );
      }
    }
  );


  /* ==========================================================
     SESSION UPDATED
     ========================================================== */

  socket.on(
    'session:updated',
    (payload) => {

      if (
        !payload ||
        payload.sessionId !==
          sessionId
      ) {
        return;
      }


      /*
       * The server is the source of truth.
       *
       * If either participant explicitly
       * closes the session, both clients
       * receive this event.
       */
      if (
        payload.status ===
        'CLOSED'
      ) {

        const closedBy =
          payload.closedBy ||
          'participant';


        disconnectSocket();


        addSystemMessage(
          `This session has been closed by ${formatClosedBy(
            closedBy
          )}.`
        );


        showToast(
          'Session ended.'
        );


        /*
         * Do NOT immediately wipe the UI.
         *
         * The user should see that the
         * session has ended.
         */
        disableChatComposer();


        /*
         * Give the UI a moment to display
         * the final system message, then
         * leave the chat.
         */
        setTimeout(
          () => {

            if (
              sessionId ===
              payload.sessionId
            ) {
              closeChat({
                preserveToast:
                  true
              });
            }

          },
          900
        );
      }
    }
  );


  /* ==========================================================
     SOCKET ERRORS
     ========================================================== */

  socket.on(
    'connect_error',
    () => {

      /*
       * A temporary socket failure must
       * NOT close the communication session.
       *
       * The REST API remains authoritative.
       */
      showToast(
        'Realtime connection unavailable. The session remains active and can reconnect.'
      );
    }
  );


  socket.on(
    'disconnect',
    () => {

      /*
       * Intentionally do nothing.
       *
       * Disconnecting a socket is NOT the
       * same thing as ending a session.
       */
    }
  );
}

function endVoiceCall() {

  if (
    socket &&
    socket.connected &&
    sessionId
  ) {

    socket.emit(
      'call:end',
      {
        sessionId
      },
      (result) => {

        if (!result?.ok) {

          console.error(
            'Unable to end voice call:',
            result?.error
          );

        }

      }
    );
  }


  /*
   * Force-release the microphone.
   */
  if (localAudioStream) {

    localAudioStream
      .getTracks()
      .forEach((track) => {
        track.stop();
      });

    localAudioStream = null;
  }


  /*
   * Close the WebRTC connection
   * and release all sender tracks.
   */
  if (peerConnection) {

    peerConnection
      .getSenders()
      .forEach((sender) => {

        if (sender.track) {
          sender.track.stop();
        }

      });

    peerConnection.onicecandidate = null;
    peerConnection.ontrack = null;

    peerConnection.close();

    peerConnection = null;
  }


  remoteDescriptionReady = false;
  pendingIceCandidates = [];


  /*
   * Remove remote audio.
   */
  if (remoteAudioElement) {

    remoteAudioElement.pause();

    remoteAudioElement.srcObject = null;

    remoteAudioElement.remove();

    remoteAudioElement = null;
  }


  /*
   * Hide End Call button immediately.
   */
  const endButton =
    document.querySelector(
      '#end-voice-call'
    );

  if (endButton) {

    endButton.hidden = true;
    endButton.style.display = 'none';
  }


  showToast(
    'Voice call ended.'
  );
}

/* ============================================================
   DISCONNECT SOCKET
   ============================================================ */

function disconnectSocket() {

  if (!socket) {
    return;
  }


  socket.disconnect();

  socket = null;
}


/* ============================================================
   MESSAGE RENDERING
   ============================================================ */

function renderIncomingMessage(
  message
) {

  const isCitizen =
    message.senderType ===
    'CITIZEN';


  /*
   * FILE messages are rendered separately
   * so their security state can be shown.
   */
  if (
    message.type === 'FILE'
  ) {

    renderFileMessage(
      message,
      isCitizen
    );

    return;
  }


  appendMessage(
    message.body,
    isCitizen
      ? 'user'
      : 'officer',
    message.createdAt
  );
}


/* ============================================================
   SYSTEM MESSAGE
   ============================================================ */

function addSystemMessage(
  text
) {

  chatBody.insertAdjacentHTML(
    'beforeend',
    `
      <div
        class="message officer-message"
      >

        <p>
          ${escapeHtml(text)}
        </p>

        <span>
          Now
        </span>

      </div>
    `
  );


  scrollChatToBottom();
}


/* ============================================================
   NORMAL MESSAGE
   ============================================================ */

function appendMessage(
  message,
  type,
  createdAt
) {

  const safeMessage =
    escapeHtml(message);


  const timestamp =
    formatTime(
      createdAt
    );


  chatBody.insertAdjacentHTML(
    'beforeend',
    `
      <div
        class="message ${
          type === 'user'
            ? 'user-message'
            : 'officer-message'
        }"
      >

        <p>
          ${safeMessage}
        </p>

        <span>
          ${timestamp}
        </span>

      </div>
    `
  );


  scrollChatToBottom();
}


/* ============================================================
   FILE MESSAGE
   ============================================================ */

function renderFileMessage(
  message,
  isCitizen
) {

  const attachment =
    message.attachment || null;

  const filename =
    attachment?.originalFilename ||
    extractAttachmentName(
      message.body
    );

  const attachmentId =
    attachment?.id || null;

  const scanStatus =
    attachment?.scanStatus ||
    'PENDING';

  const storageStatus =
    attachment?.storageStatus ||
    'STORED';

  const mimeType =
    attachment?.mimeType ||
    '';

  const wrapper =
    document.createElement('div');

  wrapper.className =
    `message ${
      isCitizen
        ? 'user-message'
        : 'officer-message'
    }`;

  const body =
    document.createElement('div');

  body.className =
    'attachment-message';

  const title =
    document.createElement('strong');

  title.textContent =
    filename;

  body.appendChild(title);

  const status =
    document.createElement('span');

  status.className =
    'attachment-scan-status';

  if (attachmentId) {

    status.dataset.attachmentScanId =
      attachmentId;

  }

  status.dataset.scanStatus =
    scanStatus;

  const statusLabels = {

    PENDING:
      'Security scan pending…',

    SCANNING:
      'Scanning for security threats…',

    CLEAN:
      'Security scan passed ✓',

    INFECTED:
      'Attachment blocked — security threat detected',

    REJECTED:
      'Attachment rejected by security scanner',

    ERROR:
      'Security scan unavailable'
  };

  status.textContent =
    statusLabels[scanStatus] ||
    'Security status unavailable';

  body.appendChild(status);

  /*
   * Only allow retrieval after the
   * server has marked the attachment
   * CLEAN and STORED.
   */
  if (
    attachmentId &&
    scanStatus === 'CLEAN' &&
    storageStatus === 'STORED'
  ) {

    const openButton =
      document.createElement('button');

    openButton.type =
      'button';

    openButton.className =
      'attachment-open-button';

    openButton.textContent =
      mimeType.startsWith('audio/')
        ? 'Play voice note'
        : 'Open attachment';

    openButton.addEventListener(
  'click',
  async () => {

    openButton.disabled = true;
    openButton.textContent = 'Opening...';

    try {

      const attachmentUrl =
        `${API_BASE}/attachments/${encodeURIComponent(
          attachmentId
        )}`;

console.log(
  'ATTACHMENT DEBUG',
  {
    attachmentId,
    sessionId,
    sessionTokenPresent:
      Boolean(sessionToken)
  }
);

const response =
  await fetch(
    attachmentUrl,
    {
      method: 'GET',

      headers: {
        Authorization:
          `Bearer ${sessionToken}`
      }
    }
  );

      console.log(
        'Attachment response:',
        response.status,
        response.statusText,
        response.headers.get(
          'content-type'
        )
      );

      if (!response.ok) {

        let serverMessage =
          `HTTP ${response.status}`;

        try {

          const errorData =
            await response.json();

          serverMessage =
            errorData?.error ||
            errorData?.message ||
            serverMessage;

        } catch {}

        throw new Error(
          `Attachment request failed: ${serverMessage}`
        );
      }

      const blob =
        await response.blob();

      console.log(
        'Attachment blob:',
        blob.type,
        blob.size
      );

      if (
        !blob ||
        blob.size === 0
      ) {

        throw new Error(
          'Server returned an empty attachment.'
        );
      }

      const url =
        URL.createObjectURL(
          blob
        );

      /*
       * Voice note
       */

      const isVoiceNote =
  filename
    .toLowerCase()
    .endsWith(
      '.webm'
    ) ||
  blob.type.startsWith(
    'audio/'
  );

if (
  isVoiceNote
) {

        const audio =
          document.createElement(
            'audio'
          );

        audio.controls = true;
        audio.preload = 'metadata';
        audio.src = url;

        audio.style.display = 'block';
        audio.style.width = '100%';
        audio.style.marginTop = '8px';

        const attachmentMessage =
          openButton.closest(
            '.attachment-message'
          );

        if (
          attachmentMessage
        ) {

          attachmentMessage.appendChild(
            audio
          );

        } else {

          openButton.parentElement.appendChild(
            audio
          );
        }

        openButton.remove();

      } else {

        /*
         * Images / PDF / video / other
         * supported files.
         */
        window.open(
          url,
          '_blank',
          'noopener,noreferrer'
        );

        setTimeout(
          () => {
            URL.revokeObjectURL(
              url
            );
          },
          60_000
        );

        openButton.disabled = false;
        openButton.textContent =
          'Open attachment';
      }

    } catch (error) {

  console.error(
    'FULL ATTACHMENT ERROR:',
    error
  );

  console.error(
    'ATTACHMENT ID:',
    attachment?.id
  );

  console.error(
    'ATTACHMENT MIME:',
    attachment?.mimeType
  );

  showToast(
    error?.message ||
    'Unable to open attachment.'
  );
}

      openButton.disabled = false;

      openButton.textContent =
  isVoiceNote
    ? 'Play voice note'
    : 'Open attachment';
    }
);

    body.appendChild(
      openButton
    );
  }

  const time =
    document.createElement('span');

  time.textContent =
    formatTime(
      message.createdAt ||
      message.created_at
    );

  wrapper.appendChild(body);
  wrapper.appendChild(time);

  chatBody.appendChild(wrapper);

  scrollChatToBottom();
}

function extractAttachmentName(
  body
) {

  const value =
    String(body || '');


  if (
    value.startsWith(
      'Attachment: '
    )
  ) {

    return value.slice(
      'Attachment: '.length
    );
  }


  return value ||
    'Attachment';
}


/* ============================================================
   ATTACHMENT SCAN UI
   ============================================================ */

function updateAttachmentScanUI(
  attachmentId,
  status,
  reason = null
) {

  const element =
    document.querySelector(
      `[data-attachment-scan-id="${CSS.escape(
        String(attachmentId)
      )}"]`
    );

  if (!element) {
    return;
  }

  const normalizedStatus =
    String(status || '')
      .toUpperCase();

  const statusLabels = {

    PENDING:
      'Security scan pending…',

    SCANNING:
      'Scanning for security threats…',

    CLEAN:
      'Security scan passed ✓',

    INFECTED:
      'Attachment blocked — security threat detected',

    REJECTED:
      'Attachment rejected by security scanner',

    ERROR:
      'Security scan unavailable'
  };

  element.textContent =
    statusLabels[normalizedStatus] ||
    'Security status unavailable';

  element.dataset.scanStatus =
    normalizedStatus;

  if (reason) {
    element.title =
      reason;
  }

  /*
   * Once the server confirms that the
   * attachment is CLEAN, expose the
   * secure playback/open control.
   */
  if (
    normalizedStatus === 'CLEAN'
  ) {

    const message =
      element.closest('.message');

    if (!message) {
      return;
    }

    /*
     * Don't create duplicate controls.
     */
    if (
      message.querySelector(
        '.attachment-open-button'
      ) ||
      message.querySelector(
        'audio'
      )
    ) {
      return;
    }

    const attachmentIdValue =
      element.dataset
        .attachmentScanId;

    if (!attachmentIdValue) {
      return;
    }

    const filenameElement =
      message.querySelector(
        'p'
      );

    const filename =
      filenameElement?.textContent ||
      '';

    /*
     * Voice-note files are audio/webm.
     * Other attachments use the normal
     * secure open flow.
     */
    const isVoiceNote =
      filename
        .toLowerCase()
        .endsWith('.webm');

    const openButton =
      document.createElement(
        'button'
      );

    openButton.type =
      'button';

    openButton.className =
      'attachment-open-button';

    openButton.textContent =
      isVoiceNote
        ? 'Play voice note'
        : 'Open attachment';

    openButton.addEventListener(
      'click',
      async () => {

        openButton.disabled =
          true;

        openButton.textContent =
          'Opening...';

        try {

const response =
  await fetch(
    `${API_BASE}/attachments/${encodeURIComponent(
      attachmentIdValue
    )}`,
    {
      method: 'GET',

      headers: {
        Authorization:
          `Bearer ${sessionToken}`
      }
    }
  );

if (!response.ok) {

  let errorMessage =
    `Unable to open attachment (${response.status})`;

  try {

    const data =
      await response.json();

    errorMessage =
      data?.error ||
      data?.message ||
      errorMessage;

  } catch {}

  throw new Error(
    errorMessage
  );
}

const blob =
  await response.blob();

const url =
  URL.createObjectURL(
    blob
  );


          if (isVoiceNote) {

            const audio =
              document.createElement(
                'audio'
              );

            audio.controls =
              true;

            audio.preload =
              'metadata';

            audio.src =
              url;

            audio.style.display =
              'block';

            audio.style.width =
              '100%';

            audio.style.marginTop =
              '8px';

            message
              .querySelector(
                '.attachment-message'
              )
              ?.appendChild(
                audio
              );

            openButton.remove();

          } else {

            window.open(
              url,
              '_blank',
              'noopener,noreferrer'
            );

            setTimeout(
              () => {
                URL.revokeObjectURL(
                  url
                );
              },
              60_000
            );

            openButton.disabled =
              false;

            openButton.textContent =
              'Open attachment';
          }

        } catch (error) {

          console.error(
            'Attachment open failed:',
            error
          );

          showToast(
            error.message ||
            'Unable to open attachment.'
          );

          openButton.disabled =
            false;

          openButton.textContent =
            isVoiceNote
              ? 'Play voice note'
              : 'Open attachment';
        }
      }
    );

    message
      .querySelector(
        '.attachment-message'
      )
      ?.appendChild(
        openButton
      );
  }
}

/* ============================================================
   ENABLE CHAT COMPOSER
   ============================================================ */

function enableChatComposer() {

  if (chatInput) {

    chatInput.disabled =
      false;

    chatInput.placeholder =
      'Type your message...';
  }


  const sendButton =
    document.querySelector(
      '#chat-form button[type="submit"]'
    );


  if (sendButton) {
    sendButton.disabled =
      false;
  }


  [
    '#call-officer',
    '#video-call',
    '#share-details',
    '#record-note',
    '#media-input',
    '#file-input'
  ].forEach(
    (selector) => {

      const element =
        document.querySelector(
          selector
        );

      if (element) {
        element.disabled =
          false;
      }
    }
  );
}


/* ============================================================
   SCROLL CHAT
   ============================================================ */

function scrollChatToBottom() {

  chatBody.scrollTop =
    chatBody.scrollHeight;
}


/* ============================================================
   TIME FORMAT
   ============================================================ */

function formatTime(
  value
) {

  if (!value) {
    return 'Now';
  }


  const date =
    new Date(value);


  if (
    Number.isNaN(
      date.getTime()
    )
  ) {
    return 'Now';
  }


  return date.toLocaleTimeString(
    [],
    {
      hour:
        'numeric',

      minute:
        '2-digit'
    }
  );
}


/* ============================================================
   CLOSED BY LABEL
   ============================================================ */

function formatClosedBy(
  closedBy
) {

  switch (
    String(
      closedBy
    ).toUpperCase()
  ) {

    case 'CITIZEN':
      return 'you';

    case 'OFFICER':
      return 'the responder';

    default:
      return 'the other participant';
  }
}


/* ============================================================
   SEND TEXT MESSAGE
   ============================================================ */

async function sendMessage(
  message
) {

  if (
    !sessionId ||
    !sessionToken
  ) {

    showToast(
      'No active secure session.'
    );

    return;
  }


  return apiRequest(
    `/sessions/${sessionId}/messages`,
    {
      method:
        'POST',

      body:
        JSON.stringify({
          type:
            'TEXT',

          body:
            message
        })
    }
  );
}


/* ============================================================
   CLOSE CHAT UI ONLY
   ============================================================ */

/*
 * IMPORTANT:
 *
 * closeChat() does NOT call the server.
 *
 * It only disconnects the local UI.
 *
 * Therefore:
 *
 * - closing the modal does NOT close session
 * - clicking outside does NOT close session
 * - pressing Escape does NOT close session
 * - temporary UI dismissal does NOT close session
 *
 * Explicit session termination uses endSession().
 */

function closeChat(
  options = {}
) {

  const {
    preserveToast = false
  } = options;


  disconnectSocket();


  modal.classList.remove(
    'is-open'
  );


  modal.setAttribute(
    'aria-hidden',
    'true'
  );


  document.body.style.overflow =
    '';


  /*
   * Clear local credentials only.
   *
   * This does NOT change the DB session.
   */
  sessionId =
    null;

  sessionToken =
    null;

  activeOfficer =
    null;

  attachmentScanStates.clear();


  enableChatComposer();


  if (
    !preserveToast
  ) {
    /*
     * No toast here.
     *
     * A user dismissing the modal
     * should not be told that the
     * server session was ended.
     */
  }
}


/* ============================================================
   EXPLICITLY END SESSION
   ============================================================ */

async function endSession() {

  if (!sessionId) {

    closeChat();

    return;
  }


  const closingSessionId =
    sessionId;


  try {

    await apiRequest(
      `/sessions/${closingSessionId}/close`,
      {
        method:
          'POST'
      }
    );


    /*
     * Only clear the local session after
     * the server confirms the close.
     */
    closeChat();


    showToast(
      'Session ended.'
    );

  } catch (error) {

    /*
     * IMPORTANT:
     *
     * Do NOT pretend the session was
     * successfully closed if the API
     * request failed.
     */
    showToast(
      error.message ||
      'The session could not be ended.'
    );
  }
}
/* ============================================================
   TOAST
   ============================================================ */

function showToast(
  message
) {

  if (!toast) {
    return;
  }


  const toastText =
    toast.querySelector(
      'span'
    );


  if (toastText) {
    toastText.textContent =
      message;
  }


  toast.classList.add(
    'is-visible'
  );


  clearTimeout(
    toastTimer
  );


  toastTimer =
    setTimeout(
      () => {

        toast.classList.remove(
          'is-visible'
        );

      },
      3500
    );
}


/* ============================================================
   HTML ESCAPING
   ============================================================ */

function escapeHtml(
  value
) {

  return String(
    value
  ).replace(
    /[&<>"']/g,
    (character) => ({
      '&':
        '&amp;',

      '<':
        '&lt;',

      '>':
        '&gt;',

      '"':
        '&quot;',

      "'":
        '&#039;'
    }[character])
  );
}


/* ============================================================
   INITIALS
   ============================================================ */

function getInitials(
  name
) {

  return String(
    name || 'R'
  )
    .split(/\s+/)
    .map(
      (part) =>
        part[0]
    )
    .join('')
    .slice(0, 2)
    .toUpperCase();
}


/* ============================================================
   LOCATION HIERARCHY EVENTS
   ============================================================ */

stateSelect.addEventListener(
  'change',
  loadDistricts
);


districtSelect.addEventListener(
  'change',
  loadPoliceUnits
);


unitSelect.addEventListener(
  'change',
  loadJurisdictions
);


jurisdictionSelect.addEventListener(
  'change',
  () => {

    updateFindButton();

    loadOfficers();
  }
);


emergencyAcknowledgement
  .addEventListener(
    'change',
    updateFindButton
  );


findOfficersButton.addEventListener(
  'click',
  () => {

    document
      .querySelector(
        '#officers-section'
      )
      ?.scrollIntoView({
        behavior:
          'smooth'
      });
  }
);


/* ============================================================
   CHAT MODAL EVENTS
   ============================================================ */

document
  .querySelector(
    '.close-modal'
  )
  ?.addEventListener(
    'click',
    closeChat
  );


/*
 * IMPORTANT:
 *
 * Clicking outside the modal only hides
 * the UI. It does NOT close the session
 * on the server.
 */
modal.addEventListener(
  'click',
  (event) => {

    if (
      event.target ===
      modal
    ) {

      closeChat();
    }
  }
);


/*
 * Escape also only dismisses the UI.
 */
document.addEventListener(
  'keydown',
  (event) => {

    if (
      event.key ===
        'Escape' &&
      modal.classList.contains(
        'is-open'
      )
    ) {

      closeChat();
    }
  }
);


/* ============================================================
   CHAT FORM
   ============================================================ */

document
  .querySelector(
    '#chat-form'
  )
  ?.addEventListener(
    'submit',
    async (event) => {

      event.preventDefault();


      const message =
        chatInput.value.trim();


      if (
        !message ||
        !sessionId
      ) {
        return;
      }


      try {

        await sendMessage(
          message
        );


        /*
         * The server broadcasts the
         * message through Socket.IO.
         *
         * Do not manually append the
         * same message here, otherwise
         * the citizen would see it twice.
         */
        chatInput.value =
          '';

      } catch (error) {

        showToast(
          error.message
        );
      }
    }
  );


/* ============================================================
   EXPLICIT END SESSION BUTTON
   ============================================================ */

const endSessionButton =
  document.querySelector(
    '#end-session'
  );


if (endSessionButton) {

  endSessionButton.addEventListener(
    'click',
    async () => {

      /*
       * Explicit termination only.
       */
      await endSession();
    }
  );
}


/* ============================================================
   CALL / VIDEO REQUESTS
   ============================================================ */

/*
 * These are REQUEST actions.
 *
 * They do not expose officer phone numbers.
 *
 * They do not pretend that direct calling
 * or WebRTC is already connected.
 */

document
  .querySelector(
    '#call-officer'
  )
  ?.addEventListener(
    'click',
    () => {

      if (!sessionId) {

        showToast(
          'Start a secure session first.'
        );

        return;
      }


      startVoiceCall();
    }
  );

const endVoiceCallButton =
  document.querySelector(
    '#end-voice-call'
  );

if (endVoiceCallButton) {

  endVoiceCallButton.addEventListener(
    'click',
    endVoiceCall
  );
}

document
  .querySelector(
    '#video-call'
  )
  ?.addEventListener(
    'click',
    () => {

      if (!sessionId) {

        showToast(
          'Start a secure session first.'
        );

        return;
      }


      showToast(
        'Video connection request capability is reserved for an authorized WebRTC integration.'
      );
    }
  );


/* ============================================================
   SHARE DETAILS
   ============================================================ */

document
  .querySelector(
    '#share-details'
  )
  ?.addEventListener(
    'click',
    () => {

      if (!sessionId) {

        showToast(
          'Start a secure session first.'
        );

        return;
      }


      showToast(
        'A consent-based details form will be introduced here. Nothing is shared automatically.'
      );
    }
  );


/* ============================================================
   VOICE NOTE
   ============================================================ */

document
  .querySelector(
    '#record-note'
  )
  ?.addEventListener(
    'click',
    async (event) => {

      const button =
        event.currentTarget;


      /*
       * Prevent starting a second recorder
       * while one is already running.
       */
      if (
        button.dataset.recording ===
        'true'
      ) {
        return;
      }


      if (
        !navigator
          .mediaDevices
          ?.getUserMedia ||
        !window.MediaRecorder
      ) {

        showToast(
          'Voice notes are not supported in this browser.'
        );

        return;
      }


      if (!sessionId) {

        showToast(
          'Start a secure session first.'
        );

        return;
      }


      try {

        const stream =
          await navigator
            .mediaDevices
            .getUserMedia({
              audio:
                true
            });


        const recorder =
          new MediaRecorder(
            stream
          );


        const chunks =
          [];


        recorder.ondataavailable =
          (recordEvent) => {

            if (
              recordEvent.data &&
              recordEvent.data.size
            ) {

              chunks.push(
                recordEvent.data
              );
            }
          };


        recorder.onstop =
          async () => {

            /*
             * Always release microphone
             * access after recording stops.
             */
            stream
              .getTracks()
              .forEach(
                (track) =>
                  track.stop()
              );


            const formData =
              new FormData();


            const mimeType =
              recorder.mimeType ||
              'audio/webm';


            const blob =
              new Blob(
                chunks,
                {
                  type:
                    mimeType
                }
              );


            if (!blob.size) {

              button.dataset.recording =
                'false';

              button.classList.remove(
                'is-recording'
              );

              const label =
                button.querySelector(
                  'span'
                );

              if (label) {
                label.textContent =
                  'Voice note';
              }

              showToast(
                'No audio was recorded.'
              );

              return;
            }


            formData.append(
              'file',
              blob,
              'voice-note.webm'
            );


            formData.append(
              'type',
              'voice'
            );


            const uploadSessionId =
              sessionId;


            try {

              const uploadResponse =
                await apiRequest(
                  `/sessions/${uploadSessionId}/attachments`,
                  {
                    method:
                      'POST',

                    body:
                      formData
                  }
                );


              const attachment =
                uploadResponse
                  ?.attachment;


              if (
                attachment?.id
              ) {

                attachmentScanStates.set(
                  attachment.id,
                  attachment.scanStatus ||
                    'PENDING'
                );


                chatBody
                  .insertAdjacentHTML(
                    'beforeend',
                    `
                      <div
                        class="message user-message"
                      >

                        <p>
                          Voice note uploaded
                        </p>

                        <span
                          class="attachment-scan-status"
                          data-attachment-scan-id="${escapeHtml(
                            attachment.id
                          )}"
                          data-scan-status="${escapeHtml(
                            attachment.scanStatus ||
                            'PENDING'
                          )}"
                        >
                          Security scan pending…
                        </span>

                        <span>
                          ${formatTime(
                            new Date()
                          )}
                        </span>

                      </div>
                    `
                  );


                scrollChatToBottom();
              }


              showToast(
                'Voice note uploaded. Security scan started.'
              );

            } catch (error) {

              showToast(
                error.message ||
                'The voice note could not be uploaded.'
              );

            } finally {

              button.dataset.recording =
                'false';

              button.classList.remove(
                'is-recording'
              );


              const label =
                button.querySelector(
                  'span'
                );


              if (label) {

                label.textContent =
                  'Voice note';
              }


              /*
               * Restore the normal click
               * handler automatically.
               */
              button.onclick =
                null;
            }
          };


        recorder.start();


        button.dataset.recording =
          'true';


        button.classList.add(
          'is-recording'
        );


        const label =
          button.querySelector(
            'span'
          );


        if (label) {

          label.textContent =
            'Stop note';
        }


        showToast(
          'Recording. Tap again to stop.'
        );


        /*
         * Stop the active recorder when
         * the same button is clicked again.
         */
        button.onclick =
          () => {

            if (
              recorder.state !==
              'inactive'
            ) {

              recorder.stop();
            }
          };

      } catch (error) {

        showToast(
          'Microphone permission is required for a voice note.'
        );
      }
    }
  );


/* ============================================================
   FILE / MEDIA UPLOADS
   ============================================================ */

[
  'media-input',
  'file-input'
].forEach(
  (inputId) => {

    const input =
      document.querySelector(
        `#${inputId}`
      );


    if (!input) {
      return;
    }


    input.addEventListener(
      'change',
      async (event) => {

        const file =
          event.target.files?.[0];


        /*
         * Reset input so selecting
         * the same file again works.
         */
        event.target.value =
          '';


        if (
          !file ||
          !sessionId
        ) {

          return;
        }


        const formData =
          new FormData();


        formData.append(
          'file',
          file
        );


        formData.append(
          'type',
          inputId ===
            'media-input'
            ? 'media'
            : 'file'
        );


        const uploadSessionId =
          sessionId;


        try {

          const uploadResponse =
            await apiRequest(
              `/sessions/${uploadSessionId}/attachments`,
              {
                method:
                  'POST',

                body:
                  formData
              }
            );


          const attachment =
            uploadResponse
              ?.attachment;


          if (
            attachment?.id
          ) {

            const initialStatus =
              attachment.scanStatus ||
              'PENDING';


            attachmentScanStates.set(
              attachment.id,
              initialStatus
            );


            chatBody
              .insertAdjacentHTML(
                'beforeend',
                `
                  <div
                    class="message user-message"
                  >

                    <p>
                      ${escapeHtml(
                        file.name
                      )}
                    </p>

                    <span
                      class="attachment-scan-status"
                      data-attachment-scan-id="${escapeHtml(
                        attachment.id
                      )}"
                      data-scan-status="${escapeHtml(
                        initialStatus
                      )}"
                    >
                      ${
                        initialStatus ===
                        'CLEAN'
                          ? 'Security scan passed ✓'
                          : 'Security scan pending…'
                      }
                    </span>

                    <span>
                      ${formatTime(
                        new Date()
                      )}
                    </span>

                  </div>
                `
              );


            scrollChatToBottom();
          }


          showToast(
            `${file.name} uploaded. Security scan started.`
          );

        } catch (error) {

          showToast(
            error.message ||
            'The attachment could not be uploaded.'
          );
        }
      }
    );
  }
);


/* ============================================================
   HELP
   ============================================================ */

document
  .querySelector(
    '#help-button'
  )
  ?.addEventListener(
    'click',
    () => {

      showToast(
        'Choose your jurisdiction, start a session, and share only information you are comfortable sharing. For immediate danger, call 112.'
      );
    }
  );
 /* ============================================================
    INITIALIZATION
    ============================================================ */

async function initializeApp() {

  /*
   * Keep the initial UI disabled until
   * the location hierarchy is ready.
   */
  updateFindButton();


  /*
   * Load states from the backend.
   *
   * No hard-coded police personnel or
   * government directory data is used.
   */
  try {

    await loadStates();

  } catch (error) {

    console.error(
      'Initial state loading failed:',
      error
    );

    showToast(
      'Unable to load the location directory. Please try again.'
    );
  }


  /*
   * Refresh button state after the
   * initial data load.
   */
  updateFindButton();


  /*
   * Activate Lucide icons if the library
   * is available.
   */
  if (
    window.lucide &&
    typeof window.lucide.createIcons ===
      'function'
  ) {

    window.lucide.createIcons();
  }
}


/* ============================================================
   GLOBAL SAFETY HANDLERS
   ============================================================ */

/*
 * Prevent an unexpected JavaScript error
 * from silently breaking the UI.
 *
 * The actual error is logged locally;
 * the user only receives a generic message.
 */
window.addEventListener(
  'error',
  (event) => {

    console.error(
      'PoliceConnect UI error:',
      event.error ||
        event.message
    );
  }
);


/*
 * Handle rejected promises that were not
 * explicitly caught by a UI action.
 */
window.addEventListener(
  'unhandledrejection',
  (event) => {

    console.error(
      'PoliceConnect unhandled promise rejection:',
      event.reason
    );
  }
);


/* ============================================================
   PAGE VISIBILITY
   ============================================================ */

/*
 * A browser tab becoming hidden or visible
 * must NOT close the active session.
 *
 * Session lifetime is controlled by the
 * server, not by tab visibility.
 *
 * Socket.IO handles reconnection separately.
 */
document.addEventListener(
  'visibilitychange',
  () => {

    if (
      document.visibilityState ===
      'visible'
    ) {

      /*
       * If a session still exists but
       * the socket was disconnected,
       * attempt a normal reconnect.
       */
      if (
        sessionId &&
        sessionToken &&
        !socket
      ) {

        connectSocket();
      }
    }
  }
);


/* ============================================================
   BEFORE-UNLOAD
   ============================================================ */

/*
 * IMPORTANT:
 *
 * Do NOT call the close-session API here.
 *
 * Closing or refreshing the browser must
 * not terminate the citizen's active session.
 */
window.addEventListener(
  'beforeunload',
  () => {

    /*
     * Socket.IO will handle the transport
     * disconnect automatically.
     *
     * The server keeps the session OPEN.
     */
  }
);


/* ============================================================
   START APPLICATION
   ============================================================ */

initializeApp();