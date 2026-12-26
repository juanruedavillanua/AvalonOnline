// Authenticated HTTP + SSE client for Ávalon Online.
// Uses same-origin HttpOnly cookies; never stores session tokens in localStorage.

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function request(method, path, body) {
  const opts = {
    method,
    credentials: 'same-origin',
    headers: {},
  };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new ApiError('No se pudo conectar con el servidor. Comprueba tu conexión.', 0, 'NETWORK_ERROR');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.error?.message || `Error ${res.status}`;
    const code = data?.error?.code || 'HTTP_ERROR';
    throw new ApiError(msg, res.status, code);
  }
  return data;
}

export function makeCommandId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export const api = {
  health: () => request('GET', '/api/health'),
  metaRoles: () => request('GET', '/api/meta/roles'),

  register: (payload) => request('POST', '/api/auth/register', payload),
  login: (payload) => request('POST', '/api/auth/login', payload),
  logout: () => request('POST', '/api/auth/logout'),
  requestReset: (email) => request('POST', '/api/auth/password-reset/request', { email }),
  confirmReset: (token, newPassword) => request('POST', '/api/auth/password-reset/confirm', { token, newPassword }),

  me: () => request('GET', '/api/me'),
  updateMe: (patch) => request('PATCH', '/api/me', patch),
  changePassword: (currentPassword, newPassword) => request('POST', '/api/me/password', { currentPassword, newPassword }),
  history: (limit = 25) => request('GET', `/api/me/history?limit=${limit}`),
  stats: () => request('GET', '/api/me/stats'),

  listRooms: () => request('GET', '/api/rooms'),
  createRoom: (payload) => request('POST', '/api/rooms', payload),
  joinRoom: (roomCode, nickname) => request('POST', '/api/rooms/join', nickname ? { roomCode, nickname } : { roomCode }),
  getBoard: (roomId) => request('GET', `/api/rooms/${roomId}/board`),
  getPrivateRole: (roomId) => request('GET', `/api/rooms/${roomId}/me`),
  setReady: (roomId, ready) => request('POST', `/api/rooms/${roomId}/ready`, { ready }),
  updateConfig: (roomId, config) => request('PATCH', `/api/rooms/${roomId}/config`, config),
  leaveRoom: (roomId) => request('POST', `/api/rooms/${roomId}/leave`),
  transferHost: (roomId, targetPlayerId) => request('POST', `/api/rooms/${roomId}/transfer-host`, { targetPlayerId }),
  claimHost: (roomId) => request('POST', `/api/rooms/${roomId}/claim-host`),
  startGame: (roomId) => request('POST', `/api/rooms/${roomId}/start`),
  heartbeat: (roomId) => request('POST', `/api/rooms/${roomId}/heartbeat`),
  sendCommand: (roomId, expectedRevision, command, commandId = makeCommandId()) =>
    request('POST', `/api/rooms/${roomId}/commands`, { commandId, expectedRevision, command }),
};

let cachedRealtimeMode = null;

async function resolveRealtimeMode() {
  if (cachedRealtimeMode) return cachedRealtimeMode;
  try {
    const info = await api.health();
    cachedRealtimeMode = info?.realtime === 'polling' ? 'polling' : 'sse';
  } catch {
    cachedRealtimeMode = 'sse';
  }
  return cachedRealtimeMode;
}

/**
 * Connects to room updates via SSE in persistent Node environments, or falls
 * back seamlessly to lightweight revision-aware polling on serverless hosts (Vercel).
 */
export function connectRoomStream(roomId, { onEvent, onStatus }) {
  let closed = false;
  let source = null;
  let pollTimer = null;
  let lastRevision = null;
  let lastUpdatedAt = null;

  const stopPolling = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const startPolling = () => {
    if (closed || pollTimer !== null) return;
    onStatus?.('connected');
    const tick = async () => {
      if (closed || (typeof document !== 'undefined' && document.hidden)) return;
      try {
        const snapshot = await api.getBoard(roomId);
        if (closed) return;
        const rev = snapshot.game?.revision ?? null;
        const updatedAt = snapshot.room?.updatedAt ?? null;
        onStatus?.('connected');
        if (lastRevision === null && lastUpdatedAt === null) {
          lastRevision = rev;
          lastUpdatedAt = updatedAt;
          onEvent?.('snapshot', {
            type: 'SNAPSHOT',
            room: snapshot.room,
            game: snapshot.game,
            log: snapshot.log,
            myPlayerId: snapshot.myPlayerId,
          });
        } else if (rev !== lastRevision || updatedAt !== lastUpdatedAt) {
          lastRevision = rev;
          lastUpdatedAt = updatedAt;
          onEvent?.('ROOM_UPDATED', {
            type: 'ROOM_UPDATED',
            roomId,
            board: {
              room: snapshot.room,
              game: snapshot.game,
              log: snapshot.log,
            },
          });
        }
      } catch {
        if (!closed) onStatus?.('reconnecting');
      }
    };
    void tick();
    pollTimer = setInterval(() => {
      void tick();
    }, 2000);
  };

  const startSse = () => {
    if (closed) return;
    const url = `/api/rooms/${encodeURIComponent(roomId)}/events`;
    source = new EventSource(url, { withCredentials: true });
    onStatus?.('connecting');

    const handle = (eventName) => (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        onStatus?.('connected');
        onEvent?.(eventName, payload);
      } catch {
        // Ignore malformed frame safely.
      }
    };

    source.onopen = () => onStatus?.('connected');
    source.onerror = () => onStatus?.('reconnecting');
    source.addEventListener('snapshot', handle('snapshot'));
    source.addEventListener('ROOM_UPDATED', handle('ROOM_UPDATED'));
    source.addEventListener('GAME_STARTED', handle('GAME_STARTED'));
    source.addEventListener('PRESENCE_UPDATED', handle('PRESENCE_UPDATED'));
  };

  void resolveRealtimeMode().then((mode) => {
    if (closed) return;
    if (mode === 'polling') startPolling();
    else startSse();
  });

  return () => {
    closed = true;
    stopPolling();
    if (source) source.close();
    onStatus?.('closed');
  };
}
