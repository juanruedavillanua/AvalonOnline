import { api, connectRoomStream } from './api.js';
import { t } from './i18n.js';

// Safe DOM builder — never injects untrusted HTML via innerHTML.
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'checked' || k === 'disabled' || k === 'selected') node[k] = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

const state = {
  view: 'loading', // landing | auth | menu | profile | room
  authTab: 'login',
  user: null,
  stats: null,
  history: [],
  rooms: [],
  meta: null,
  board: null, // { room, game, log, myPlayerId }
  privateRole: null,
  roleRevealed: false,
  selectedTeam: new Set(),
  selectedTarget: null,
  streamStatus: 'closed',
  closeStream: null,
  heartbeatTimer: null,
  busy: false,
};

const appRoot = document.getElementById('app-root');
const headerEl = document.getElementById('app-header');
const headerStatusEl = document.getElementById('header-status');
const toastContainer = document.getElementById('toast-container');
const modalRoot = document.getElementById('modal-root');

function showToast(message, type = 'info') {
  const toast = el('div', { class: `toast ${type}`, text: message });
  toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 3800);
}

function applyUserMotionPrefs() {
  const prefs = state.user?.preferences;
  const reduce = Boolean(prefs?.reducedMotion || prefs?.animationsEnabled === false);
  document.body.classList.toggle('reduce-motion', reduce);
}

function avatarBadge(avatarId, small = false) {
  const info = t.avatars[avatarId] || t.avatars['knight-blue'];
  return el('div', { class: `avatar-badge${small ? ' sm' : ''}`, title: info.label, text: info.icon });
}

function closeRoomStream() {
  if (state.closeStream) {
    state.closeStream();
    state.closeStream = null;
  }
  if (state.heartbeatTimer) {
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
  }
  state.streamStatus = 'closed';
}

function openRoomStreamFor(roomId) {
  closeRoomStream();
  state.closeStream = connectRoomStream(roomId, {
    onStatus: (status) => {
      state.streamStatus = status;
      renderHeader();
    },
    onEvent: async (eventName, payload) => {
      if (!state.board || state.board.room.roomId !== roomId) {
        if (eventName !== 'snapshot') return;
      }
      const prevRev = state.board?.game?.revision ?? -1;
      const nextRev = payload.game?.revision ?? -1;
      // Ignore stale revision events safely
      if (eventName !== 'snapshot' && nextRev >= 0 && prevRev >= 0 && nextRev < prevRev) return;

      state.board = {
        room: payload.room,
        game: payload.game,
        log: payload.log,
        myPlayerId: payload.myPlayerId || state.board?.myPlayerId,
      };
      if (payload.game && !state.privateRole && (payload.game.phase !== 'LOBBY')) {
        await loadPrivateRole(roomId);
      }
      if (eventName === 'GAME_STARTED') {
        state.selectedTeam.clear();
        state.selectedTarget = null;
        state.roleRevealed = false;
        await loadPrivateRole(roomId);
        showToast('La partida ha comenzado. Consulta tu carta secreta.', 'success');
      }
      if (payload.game?.phase !== 'TEAM_PROPOSAL') {
        state.selectedTeam.clear();
      }
      render();
    },
  });

  state.heartbeatTimer = setInterval(() => {
    if (state.board?.room?.roomId) {
      api.heartbeat(state.board.room.roomId).catch(() => {});
    }
  }, 25_000);
}

async function loadPrivateRole(roomId) {
  try {
    state.privateRole = await api.getPrivateRole(roomId);
  } catch {
    state.privateRole = null;
  }
}

async function enterRoom(roomId) {
  const board = await api.getBoard(roomId);
  state.board = board;
  state.privateRole = null;
  state.roleRevealed = false;
  state.selectedTeam.clear();
  state.selectedTarget = null;
  try {
    sessionStorage.setItem('avalon_active_room_id', roomId);
  } catch { /* ignore storage errors */ }
  if (board.game) await loadPrivateRole(roomId);
  state.view = 'room';
  openRoomStreamFor(roomId);
  render();
}

function clearSavedRoom() {
  try {
    sessionStorage.removeItem('avalon_active_room_id');
  } catch { /* ignore storage errors */ }
}

async function refreshMenuData() {
  const [meRes, roomsRes, histRes] = await Promise.all([
    api.me(),
    api.listRooms(),
    api.history(15),
  ]);
  state.user = meRes.user;
  state.stats = meRes.stats;
  state.rooms = roomsRes.rooms;
  state.history = histRes.history;
  applyUserMotionPrefs();
}

function closeModal() {
  modalRoot.classList.add('hidden');
  modalRoot.replaceChildren();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modalRoot.classList.contains('hidden')) {
    closeModal();
  }
});

function openRulesModal() {
  modalRoot.replaceChildren(
    el('div', { class: 'panel modal-card' }, [
      el('div', { class: 'row-between' }, [
        el('h2', { text: t.rulesTitle }),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Cerrar', onClick: closeModal }),
      ]),
      el('div', { class: 'stack mt-2 text-secondary' }, [
        el('p', { text: 'Ávalon enfrenta a los Leales de Arturo (el Bien) contra los Esbirros de Mordred (el Mal) en 5 misiones secretas.' }),
        el('div', { class: 'panel-subtle' }, [
          el('h4', { text: 'Objetivo de cada bando' }),
          el('p', { class: 'mt-1', text: '• El Bien gana si completa 3 misiones con éxito y logra proteger a Merlín del Asesino.' }),
          el('p', { text: '• El Mal gana si fracasan 3 misiones, se rechazan 5 equipos seguidos o el Asesino identifica a Merlín al final.' }),
        ]),
        el('div', { class: 'panel-subtle' }, [
          el('h4', { text: 'Cómo se juega cada ronda' }),
          el('p', { class: 'mt-1', text: '1. El Líder propone un equipo del tamaño indicado en la misión.' }),
          el('p', { text: '2. Votación del equipo: si está habilitada en modo online todos votan Aprobar/Rechazar en secreto; en modo administrador el anfitrión registra el resultado de la mesa. Empate = rechazo.' }),
          el('p', { text: '3. Misión secreta: los elegidos votan Éxito o Fracaso (el Bien solo puede votar Éxito).' }),
          el('p', { text: '4. Revelación anónima: se mezclan y muestran las cartas una a una. En la 4.ª misión con 7 o más jugadores se requieren 2 Fracasos para fallar.' }),
        ]),
        el('div', { class: 'panel-subtle' }, [
          el('h4', { text: 'Personajes especiales' }),
          el('p', { class: 'mt-1', text: '• Merlín ve al Mal (salvo Mordred y Oberón). • Percival ve a Merlín y Morgana sin distinguirlos. • Mordred es invisible para Merlín. • Oberón no conoce al Mal ni es conocido por nadie. • El Asesino tiene el tiro final si el Bien completa 3 misiones.' }),
        ]),
      ]),
    ]),
  );
  modalRoot.classList.remove('hidden');
}

modalRoot.addEventListener('click', (e) => {
  if (e.target === modalRoot) closeModal();
});

document.getElementById('brand-home-btn').addEventListener('click', async () => {
  if (!state.user) {
    state.view = 'landing';
    render();
    return;
  }
  closeRoomStream();
  clearSavedRoom();
  state.board = null;
  await refreshMenuData();
  state.view = 'menu';
  render();
});

document.getElementById('nav-rules-btn').addEventListener('click', openRulesModal);
document.getElementById('nav-profile-btn').addEventListener('click', async () => {
  if (!state.user) return;
  closeRoomStream();
  clearSavedRoom();
  await refreshMenuData();
  state.view = 'profile';
  render();
});

document.getElementById('nav-logout-btn').addEventListener('click', async () => {
  try {
    await api.logout();
  } catch { /* ignore */ }
  closeRoomStream();
  clearSavedRoom();
  state.user = null;
  state.board = null;
  state.privateRole = null;
  state.view = 'landing';
  render();
  showToast('Sesión cerrada.');
});

function renderHeader() {
  if (state.view === 'landing' || state.view === 'auth' || state.view === 'loading') {
    headerEl.classList.add('hidden');
    return;
  }
  headerEl.classList.remove('hidden');
  headerStatusEl.replaceChildren();
  if (state.view === 'room' && state.board) {
    const label = state.streamStatus === 'connected' ? 'En vivo' : state.streamStatus === 'reconnecting' ? 'Reconectando…' : 'Conectando…';
    headerStatusEl.appendChild(
      el('div', { class: 'live-pill' }, [
        el('span', { class: `live-dot ${state.streamStatus}` }),
        el('span', { text: `${label} · ${state.board.room.roomCode}` }),
      ]),
    );
  } else if (state.user) {
    headerStatusEl.appendChild(el('span', { text: state.user.displayName }));
  }
}

function renderLanding() {
  return el('section', { class: 'landing' }, [
    el('div', {}, [
      el('div', { class: 'hero-crest', text: '♛' }),
      el('h1', { class: 'hero-title', text: t.appName }),
      el('div', { class: 'hero-divider' }),
      el('p', { class: 'hero-subtitle', text: t.tagline }),
    ]),
    el('div', { class: 'hero-actions' }, [
      el('button', {
        class: 'btn btn-primary btn-lg',
        type: 'button',
        text: t.playNow,
        onClick: () => {
          state.authTab = 'login';
          state.view = 'auth';
          render();
        },
      }),
      el('button', {
        class: 'btn btn-lg',
        type: 'button',
        text: t.register,
        onClick: () => {
          state.authTab = 'register';
          state.view = 'auth';
          render();
        },
      }),
      el('button', {
        class: 'btn btn-ghost btn-lg',
        type: 'button',
        text: 'Cómo jugar',
        onClick: openRulesModal,
      }),
    ]),
    el('div', { class: 'hero-factions' }, [
      el('article', { class: 'faction-preview good' }, [
        el('h3', { text: 'Leales de Arturo' }),
        el('p', { text: 'Completa tres misiones y protege la identidad de Merlín.' }),
      ]),
      el('article', { class: 'faction-preview evil' }, [
        el('h3', { text: 'Esbirros de Mordred' }),
        el('p', { text: 'Infiltra el consejo, sabotea misiones y descubre a Merlín.' }),
      ]),
    ]),
  ]);
}

function renderAuth() {
  const errBox = el('div', { class: 'form-error hidden' });
  const setErr = (msg) => {
    if (!msg) {
      errBox.classList.add('hidden');
      errBox.textContent = '';
    } else {
      errBox.textContent = msg;
      errBox.classList.remove('hidden');
    }
  };

  let form;
  if (state.authTab === 'login') {
    const email = el('input', { class: 'input', type: 'email', name: 'email', required: true, autocomplete: 'email', placeholder: 'caballero@camelot.es' });
    const pass = el('input', { class: 'input', type: 'password', name: 'password', required: true, autocomplete: 'current-password', placeholder: '••••••••' });
    form = el('form', {
      onSubmit: async (e) => {
        e.preventDefault();
        setErr('');
        try {
          const res = await api.login({ email: email.value, password: pass.value });
          state.user = res.user;
          await refreshMenuData();
          state.view = 'menu';
          render();
        } catch (err) {
          setErr(err.message);
        }
      },
    }, [
      el('div', { class: 'field' }, [el('label', { text: 'Correo electrónico' }), email]),
      el('div', { class: 'field' }, [el('label', { text: 'Contraseña' }), pass]),
      errBox,
      el('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Entrar al castillo' }),
    ]);
  } else if (state.authTab === 'register') {
    const name = el('input', { class: 'input', type: 'text', required: true, minlength: 2, maxlength: 24, placeholder: 'Sir Lancelot' });
    const email = el('input', { class: 'input', type: 'email', required: true, autocomplete: 'email', placeholder: 'lancelot@camelot.es' });
    const pass = el('input', { class: 'input', type: 'password', required: true, minlength: 8, autocomplete: 'new-password', placeholder: 'Mínimo 8 caracteres' });
    form = el('form', {
      onSubmit: async (e) => {
        e.preventDefault();
        setErr('');
        try {
          const res = await api.register({ displayName: name.value, email: email.value, password: pass.value });
          state.user = res.user;
          await refreshMenuData();
          state.view = 'menu';
          render();
          showToast('Cuenta creada. ¡Bienvenido a Ávalon!', 'success');
        } catch (err) {
          setErr(err.message);
        }
      },
    }, [
      el('div', { class: 'field' }, [el('label', { text: 'Nombre visible' }), name]),
      el('div', { class: 'field' }, [el('label', { text: 'Correo electrónico' }), email]),
      el('div', { class: 'field' }, [el('label', { text: 'Contraseña' }), pass]),
      errBox,
      el('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Crear cuenta' }),
    ]);
  } else {
    const email = el('input', { class: 'input', type: 'email', required: true, placeholder: 'tu-correo@camelot.es' });
    const token = el('input', { class: 'input', type: 'text', placeholder: 'Código de recuperación (si ya lo tienes)' });
    const newPass = el('input', { class: 'input', type: 'password', minlength: 8, placeholder: 'Nueva contraseña' });
    form = el('div', { class: 'stack' }, [
      el('form', {
        onSubmit: async (e) => {
          e.preventDefault();
          setErr('');
          try {
            await api.requestReset(email.value);
            showToast('Si el correo existe, se ha generado la solicitud de recuperación.', 'success');
          } catch (err) {
            setErr(err.message);
          }
        },
      }, [
        el('div', { class: 'field' }, [el('label', { text: 'Solicitar recuperación' }), email]),
        el('button', { class: 'btn btn-block', type: 'submit', text: 'Enviar solicitud' }),
      ]),
      el('div', { class: 'panel-subtle' }, [
        el('form', {
          onSubmit: async (e) => {
            e.preventDefault();
            setErr('');
            try {
              await api.confirmReset(token.value, newPass.value);
              showToast('Contraseña restablecida. Inicia sesión.', 'success');
              state.authTab = 'login';
              render();
            } catch (err) {
              setErr(err.message);
            }
          },
        }, [
          el('div', { class: 'field' }, [el('label', { text: 'Confirmar código' }), token]),
          el('div', { class: 'field' }, [el('label', { text: 'Nueva contraseña' }), newPass]),
          el('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Cambiar contraseña' }),
        ]),
      ]),
      errBox,
    ]);
  }

  return el('section', { class: 'auth-wrap panel' }, [
    el('div', { class: 'row-between' }, [
      el('h2', { text: 'Acceso' }),
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Volver', onClick: () => { state.view = 'landing'; render(); } }),
    ]),
    el('div', { class: 'tabs mt-2' }, [
      el('button', { class: `tab-btn${state.authTab === 'login' ? ' active' : ''}`, type: 'button', text: 'Entrar', onClick: () => { state.authTab = 'login'; render(); } }),
      el('button', { class: `tab-btn${state.authTab === 'register' ? ' active' : ''}`, type: 'button', text: 'Registrarse', onClick: () => { state.authTab = 'register'; render(); } }),
      el('button', { class: `tab-btn${state.authTab === 'reset' ? ' active' : ''}`, type: 'button', text: 'Recuperar', onClick: () => { state.authTab = 'reset'; render(); } }),
    ]),
    form,
  ]);
}

function renderMenu() {
  const maxSelect = el('select', { class: 'select' }, [5, 6, 7, 8, 9, 10].map((n) => el('option', { value: n, text: `${n} jugadores` })));
  const voteSelect = el('select', { class: 'select' }, [
    el('option', { value: 'ONLINE', text: 'Online (cada jugador vota)' }),
    el('option', { value: 'ADMIN', text: 'Deshabilitada (registra el anfitrión)' }),
  ]);
  const codeInput = el('input', { class: 'input input-code', type: 'text', maxlength: 6, placeholder: 'ABC234', required: true });

  const stats = state.stats || { totalGames: 0, wins: 0, losses: 0, winRate: 0, goodWins: 0, evilWins: 0 };

  return el('section', { class: 'stack' }, [
    el('div', { class: 'panel profile-banner' }, [
      el('div', { class: 'profile-identity' }, [
        avatarBadge(state.user.avatarId),
        el('div', {}, [
          el('h2', { text: state.user.displayName }),
          el('p', { class: 'text-muted', text: `${stats.totalGames} partidas · ${stats.winRate}% victorias` }),
        ]),
      ]),
      el('div', { class: 'row' }, [
        el('button', { class: 'btn btn-sm', type: 'button', text: 'Perfil y ajustes', onClick: () => { state.view = 'profile'; render(); } }),
      ]),
    ]),

    el('div', { class: 'menu-grid' }, [
      el('div', { class: 'panel stack' }, [
        el('h3', { text: 'Crear sala privada' }),
        el('p', { class: 'text-muted', text: 'Serás el anfitrión y podrás configurar los personajes antes de empezar.' }),
        el('div', { class: 'field' }, [el('label', { text: 'Tamaño máximo' }), maxSelect]),
        el('div', { class: 'field' }, [el('label', { text: 'Votación de equipos' }), voteSelect]),
        el('button', {
          class: 'btn btn-primary btn-block',
          type: 'button',
          text: 'Crear sala',
          onClick: async () => {
            try {
              const res = await api.createRoom({
                config: {
                  maxPlayers: Number(maxSelect.value),
                  teamVoteMode: voteSelect.value,
                },
              });
              await enterRoom(res.room.roomId);
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        }),
      ]),

      el('form', {
        class: 'panel stack',
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            const res = await api.joinRoom(codeInput.value.trim().toUpperCase());
            await enterRoom(res.room.roomId);
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      }, [
        el('h3', { text: 'Unirse con código' }),
        el('p', { class: 'text-muted', text: 'Introduce el código de 6 caracteres compartido por el anfitrión.' }),
        el('div', { class: 'field' }, [el('label', { text: 'Código de invitación' }), codeInput]),
        el('button', { class: 'btn btn-good btn-block', type: 'submit', text: 'Entrar a la sala' }),
      ]),
    ]),

    state.rooms.length > 0
      ? el('div', { class: 'panel stack' }, [
          el('h3', { text: 'Tus salas' }),
          el('div', { class: 'player-list' }, state.rooms.map((r) =>
            el('div', { class: 'player-row' }, [
              el('div', { class: 'row' }, [
                el('span', { class: 'badge badge-gold', text: r.roomCode }),
                el('span', { class: 'text-secondary', text: `${r.participants.length}/${r.config.maxPlayers} jugadores` }),
                el('span', { class: 'badge badge-wait', text: t.phases[r.status] || r.status }),
              ]),
              el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: 'Entrar', onClick: () => enterRoom(r.roomId) }),
            ]),
          )),
        ])
      : null,

    el('div', { class: 'panel' }, [
      el('h3', { text: 'Estadísticas' }),
      el('div', { class: 'stats-strip' }, [
        el('div', { class: 'stat-tile' }, [el('strong', { text: stats.totalGames }), el('span', { text: 'Partidas' })]),
        el('div', { class: 'stat-tile' }, [el('strong', { text: stats.wins }), el('span', { text: 'Victorias' })]),
        el('div', { class: 'stat-tile' }, [el('strong', { text: stats.losses }), el('span', { text: 'Derrotas' })]),
        el('div', { class: 'stat-tile' }, [el('strong', { text: `${stats.winRate}%` }), el('span', { text: 'Éxito' })]),
        el('div', { class: 'stat-tile' }, [el('strong', { text: stats.goodWins }), el('span', { text: 'Con el Bien' })]),
        el('div', { class: 'stat-tile' }, [el('strong', { text: stats.evilWins }), el('span', { text: 'Con el Mal' })]),
      ]),
    ]),
  ]);
}

function renderProfile() {
  let chosenAvatar = state.user.avatarId;
  const nameInput = el('input', { class: 'input', type: 'text', value: state.user.displayName, minlength: 2, maxlength: 24 });
  const soundChk = el('input', { type: 'checkbox', checked: state.user.preferences.soundEnabled });
  const animChk = el('input', { type: 'checkbox', checked: state.user.preferences.animationsEnabled });
  const reduceChk = el('input', { type: 'checkbox', checked: state.user.preferences.reducedMotion });

  const avatarGrid = el('div', { class: 'avatar-grid' });
  const paintAvatars = () => {
    avatarGrid.replaceChildren(
      ...Object.entries(t.avatars).map(([id, meta]) =>
        el('button', {
          type: 'button',
          class: `avatar-choice${chosenAvatar === id ? ' selected' : ''}`,
          onClick: () => {
            chosenAvatar = id;
            paintAvatars();
          },
        }, [
          avatarBadge(id, true),
          el('span', { text: meta.label }),
        ]),
      ),
    );
  };
  paintAvatars();

  return el('section', { class: 'stack' }, [
    el('div', { class: 'row-between' }, [
      el('h2', { text: 'Perfil y preferencias' }),
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Volver al menú', onClick: () => { state.view = 'menu'; render(); } }),
    ]),
    el('div', { class: 'menu-grid' }, [
      el('form', {
        class: 'panel stack',
        onSubmit: async (e) => {
          e.preventDefault();
          try {
            const res = await api.updateMe({
              displayName: nameInput.value,
              avatarId: chosenAvatar,
              preferences: {
                soundEnabled: soundChk.checked,
                animationsEnabled: animChk.checked,
                reducedMotion: reduceChk.checked,
              },
            });
            state.user = res.user;
            applyUserMotionPrefs();
            showToast('Perfil actualizado.', 'success');
            render();
          } catch (err) {
            showToast(err.message, 'error');
          }
        },
      }, [
        el('div', { class: 'field' }, [el('label', { text: 'Nombre visible' }), nameInput]),
        el('div', { class: 'field' }, [el('label', { text: 'Avatar medieval' }), avatarGrid]),
        el('div', { class: 'toggle-row' }, [el('span', { text: 'Sonido' }), soundChk]),
        el('div', { class: 'toggle-row' }, [el('span', { text: 'Animaciones cinematográficas' }), animChk]),
        el('div', { class: 'toggle-row' }, [el('span', { text: 'Reducir movimiento' }), reduceChk]),
        el('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Guardar cambios' }),
      ]),
      el('div', { class: 'panel stack' }, [
        el('h3', { text: 'Historial reciente' }),
        state.history.length === 0
          ? el('p', { class: 'text-muted', text: 'Todavía no has jugado ninguna partida.' })
          : el('table', { class: 'data-table' }, [
              el('thead', {}, el('tr', {}, [
                el('th', { text: 'Sala' }),
                el('th', { text: 'Rol' }),
                el('th', { text: 'Resultado' }),
              ])),
              el('tbody', {}, state.history.map((h) =>
                el('tr', {}, [
                  el('td', { text: h.roomCode || '—' }),
                  el('td', { text: state.meta?.roles?.[h.myRole]?.name || h.myRole }),
                  el('td', {}, el('span', { class: `badge ${h.won ? 'badge-ready' : 'badge-offline'}`, text: h.won ? 'Victoria' : 'Derrota' })),
                ]),
              )),
            ]),
      ]),
    ]),
  ]);
}

function renderLobby(board) {
  const { room, myPlayerId } = board;
  const me = room.participants.find((p) => p.playerId === myPlayerId);
  const isHost = room.hostPlayerId === myPlayerId;
  const hostObj = room.participants.find((p) => p.playerId === room.hostPlayerId);
  const hostOffline = hostObj && !hostObj.connected;

  const updateCfg = async (patch) => {
    try {
      await api.updateConfig(room.roomId, patch);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const roleToggle = (key, label) => {
    const chk = el('input', {
      type: 'checkbox',
      checked: Boolean(room.config.roles[key]),
      disabled: !isHost,
      onChange: () => updateCfg({ roles: { ...room.config.roles, [key]: chk.checked } }),
    });
    return el('div', { class: 'toggle-row' }, [el('span', { text: label }), chk]);
  };

  return el('section', { class: 'stack' }, [
    el('div', { class: 'room-code-box' }, [
      el('div', {}, [
        el('div', { class: 'text-muted', text: 'Código de invitación' }),
        el('div', { class: 'room-code-value', text: room.roomCode }),
      ]),
      el('div', { class: 'row' }, [
        el('button', {
          class: 'btn btn-sm',
          type: 'button',
          text: 'Copiar código',
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(room.roomCode);
              showToast('Código copiado al portapapeles.', 'success');
            } catch {
              showToast(`Código: ${room.roomCode}`);
            }
          },
        }),
        el('button', {
          class: 'btn btn-ghost btn-sm',
          type: 'button',
          text: 'Salir de la sala',
          onClick: async () => {
            await api.leaveRoom(room.roomId).catch(() => {});
            closeRoomStream();
            state.board = null;
            await refreshMenuData();
            state.view = 'menu';
            render();
          },
        }),
      ]),
    ]),

    el('div', { class: 'lobby-grid' }, [
      el('div', { class: 'panel stack' }, [
        el('div', { class: 'row-between' }, [
          el('h3', { text: `Caballeros (${room.participants.length}/${room.config.maxPlayers})` }),
          hostOffline && !isHost
            ? el('button', {
                class: 'btn btn-sm btn-primary',
                type: 'button',
                text: 'Reclamar anfitrión',
                onClick: async () => {
                  try {
                    await api.claimHost(room.roomId);
                    showToast('Ahora eres el anfitrión.', 'success');
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              })
            : null,
        ]),
        el('div', { class: 'player-list' }, room.participants.map((p) =>
          el('div', { class: 'player-row' }, [
            el('div', { class: 'player-row-left' }, [
              avatarBadge(p.avatarId, true),
              el('span', { class: 'player-name', text: p.nickname + (p.playerId === myPlayerId ? ' (tú)' : '') }),
              p.isHost ? el('span', { class: 'badge badge-gold', text: 'Anfitrión' }) : null,
            ]),
            el('div', { class: 'row' }, [
              !p.connected ? el('span', { class: 'badge badge-offline', text: 'Desconectado' }) : null,
              el('span', { class: `badge ${p.ready || p.isHost ? 'badge-ready' : 'badge-wait'}`, text: p.ready || p.isHost ? 'Listo' : 'Esperando' }),
            ]),
          ]),
        )),
        el('div', { class: 'row mt-2' }, [
          !isHost && me
            ? el('button', {
                class: `btn ${me.ready ? '' : 'btn-good'} btn-block`,
                type: 'button',
                text: me.ready ? 'Marcar como no listo' : '¡Estoy listo!',
                onClick: async () => {
                  try {
                    await api.setReady(room.roomId, !me.ready);
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              })
            : null,
          isHost
            ? el('button', {
                class: 'btn btn-primary btn-lg btn-block',
                type: 'button',
                disabled: room.participants.length < 5 || room.participants.some((p) => !p.isHost && !p.ready),
                text: room.participants.length < 5 ? `Faltan ${5 - room.participants.length} jugadores` : 'Iniciar partida',
                onClick: async () => {
                  try {
                    await api.startGame(room.roomId);
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                },
              })
            : null,
        ]),
      ]),

      el('div', { class: 'panel stack' }, [
        el('h3', { text: 'Configuración' }),
        el('div', { class: 'field' }, [
          el('label', { text: 'Máximo de jugadores' }),
          el('select', {
            class: 'select',
            disabled: !isHost,
            onChange: (e) => updateCfg({ maxPlayers: Number(e.target.value) }),
          }, [5, 6, 7, 8, 9, 10].map((n) => el('option', { value: n, text: `${n} jugadores`, selected: room.config.maxPlayers === n }))),
        ]),
        el('div', { class: 'field' }, [
          el('label', { text: 'Votación de equipos' }),
          el('select', {
            class: 'select',
            disabled: !isHost,
            onChange: (e) => updateCfg({ teamVoteMode: e.target.value }),
          }, [
            el('option', { value: 'ONLINE', text: 'Habilitada (voto online individual)', selected: room.config.teamVoteMode === 'ONLINE' }),
            el('option', { value: 'ADMIN', text: 'Deshabilitada (anfitrión registra)', selected: room.config.teamVoteMode === 'ADMIN' }),
          ]),
        ]),
        el('div', { class: 'panel-subtle' }, [
          el('h4', { text: 'Personajes especiales' }),
          roleToggle('usePercival', 'Percival (Bien)'),
          roleToggle('useMorgana', 'Morgana (Mal)'),
          roleToggle('useMordred', 'Mordred (Mal, oculto a Merlín)'),
          roleToggle('useOberon', 'Oberón (Mal solitario)'),
        ]),
      ]),
    ]),
  ]);
}

function renderRoleCard() {
  const priv = state.privateRole;
  if (!priv) {
    return el('div', { class: 'panel-subtle text-muted', text: 'Cargando carta secreta…' });
  }
  const side = priv.roleView.side;
  const sideClass = side === 'GOOD' ? 'good' : 'evil';
  const toggleBtn = el('button', {
    class: 'btn btn-sm btn-block mt-1',
    type: 'button',
    text: state.roleRevealed ? 'Ocultar identidad' : 'Ver mi identidad secreta',
    onClick: () => {
      state.roleRevealed = !state.roleRevealed;
      render();
    },
  });

  if (!state.roleRevealed) {
    return el('div', { class: 'stack' }, [
      el('div', { class: 'role-card hidden-card' }, [
        el('div', { style: 'font-size:2.4rem;color:var(--gold-bright)', text: '♛' }),
        el('h4', { class: 'mt-1', text: 'Identidad protegida' }),
        el('p', { class: 'text-muted mt-1', text: 'Pulsa para revelar tu rol sin que otros miren.' }),
      ]),
      toggleBtn,
    ]);
  }

  return el('div', { class: 'stack' }, [
    el('div', { class: `role-card ${sideClass}` }, [
      el('span', { class: `badge ${sideClass === 'good' ? 'badge-good' : 'badge-evil'}`, text: t.sides[side] }),
      el('h3', { class: 'mt-1', text: priv.metadata.name }),
      el('p', { class: 'text-secondary mt-1', style: 'font-size:0.86rem', text: priv.metadata.description }),
      priv.seesPlayers.length > 0
        ? el('div', { class: 'mt-2' }, [
            el('div', { class: 'text-muted', style: 'font-size:0.78rem', text: 'Jugadores revelados a tu vista:' }),
            el('div', { class: 'row mt-1' }, priv.seesPlayers.map((p) =>
              el('span', { class: 'badge badge-gold', text: p.nickname }),
            )),
            priv.roleView.initialKnowledge.note
              ? el('p', { class: 'text-muted mt-1', style: 'font-size:0.75rem', text: priv.roleView.initialKnowledge.note })
              : null,
          ])
        : el('p', { class: 'text-muted mt-2', style: 'font-size:0.8rem', text: 'No conoces identidades secretas.' }),
    ]),
    toggleBtn,
  ]);
}

function renderActiveGame(board) {
  const { room, game, log, myPlayerId } = board;
  const sizes = t.missionCount[game.playerCount] || [2, 3, 2, 3, 3];
  const isLeader = game.leaderPlayerId === myPlayerId;
  const isAdmin = game.adminPlayerId === myPlayerId;
  const isOnTeam = game.proposedTeam.includes(myPlayerId);
  const mySide = state.privateRole?.roleView?.side;
  const myRole = state.privateRole?.roleView?.role;
  const requiredTeamSize = sizes[game.missionNumber - 1];
  const participantById = new Map(room.participants.map((p) => [p.playerId, p]));
  const adminPlayer = game.players.find((p) => p.id === game.adminPlayerId);
  const canClaimAdmin = adminPlayer && !adminPlayer.connected && game.phase !== 'FINISHED' && game.phase !== 'CANCELLED';

  const send = async (command, successMsg) => {
    if (state.busy) return;
    state.busy = true;
    const cmdId = (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function')
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      await api.sendCommand(room.roomId, game.revision, command, cmdId);
      if (successMsg) showToast(successMsg, 'success');
    } catch (err) {
      if (err && err.status === 0) {
        // One automatic idempotent retry on transient network drop using the same commandId.
        try {
          await api.sendCommand(room.roomId, game.revision, command, cmdId);
          if (successMsg) showToast(successMsg, 'success');
          return;
        } catch (retryErr) {
          showToast(retryErr.message, 'error');
          return;
        }
      }
      if (err && err.code === 'REVISION_CONFLICT') {
        try {
          state.board = await api.getBoard(room.roomId);
          render();
        } catch { /* ignore */ }
        showToast('El tablero se ha actualizado. Revisa el estado e inténtalo de nuevo.', 'info');
        return;
      }
      showToast(err.message, 'error');
    } finally {
      state.busy = false;
    }
  };

  // Mission track
  const missionTrack = el('div', { class: 'mission-track' }, sizes.map((size, idx) => {
    const mNum = idx + 1;
    const rec = game.missions.find((m) => m.number === mNum && m.result);
    const isCurrent = game.missionNumber === mNum && game.phase !== 'FINISHED' && game.phase !== 'ASSASSINATION';
    const cls = `mission-node${rec ? (rec.result === 'SUCCESS' ? ' success' : ' fail') : ''}${isCurrent ? ' current' : ''}`;
    return el('div', { class: cls, title: `Misión ${mNum}: ${size} jugadores` }, [
      el('span', { class: 'm-size', text: rec ? (rec.result === 'SUCCESS' ? '✓' : '✕') : size }),
      el('span', { class: 'm-num', text: `M${mNum}` }),
      game.playerCount >= 7 && mNum === 4 ? el('span', { class: 'm-two', text: '2×✕' }) : null,
    ]);
  }));

  // Circular Round Table
  const stage = el('div', { class: 'round-table-stage' }, [
    el('div', { class: 'round-table-surface' }, [
      el('div', { class: 'table-phase-label', text: t.phases[game.phase] || game.phase }),
      el('div', { class: 'table-phase-sub', text: `Misión ${game.missionNumber} · Propuesta ${game.currentProposalNumber}` }),
    ]),
  ]);

  const count = game.players.length;
  game.players.forEach((p, idx) => {
    const angle = (-Math.PI / 2) + (2 * Math.PI * idx) / count;
    const rx = 44;
    const ry = 44;
    const left = 50 + rx * Math.cos(angle);
    const top = 50 + ry * Math.sin(angle);
    const meta = participantById.get(p.id);
    const isProposed = game.proposedTeam.includes(p.id);
    const isSelected = state.selectedTeam.has(p.id) || state.selectedTarget === p.id;
    const canSelectForTeam = game.phase === 'TEAM_PROPOSAL' && isLeader;
    const canSelectForAssassin = game.phase === 'ASSASSINATION' && myRole === 'ASSASSIN';
    const selectable = canSelectForTeam || canSelectForAssassin;
    const votedTeam = game.teamVoteProgress?.votedPlayerIds?.includes(p.id);
    const votedMission = game.missionVoteProgress?.votedPlayerIds?.includes(p.id);

    const seat = el('button', {
      type: 'button',
      class: `table-seat${selectable ? ' selectable' : ''}${isSelected ? ' selected' : ''}${isProposed && !isSelected ? ' proposed' : ''}${!p.connected ? ' offline' : ''}`,
      style: `left:${left}%;top:${top}%`,
      disabled: !selectable,
      'aria-label': `${p.name}${p.id === game.leaderPlayerId ? ', líder' : ''}${p.connected ? ', conectado' : ', desconectado'}`,
      'aria-pressed': selectable ? String(isSelected) : undefined,
      onClick: () => {
        if (canSelectForTeam) {
          if (state.selectedTeam.has(p.id)) state.selectedTeam.delete(p.id);
          else if (state.selectedTeam.size < requiredTeamSize) state.selectedTeam.add(p.id);
          else showToast(`Solo puedes elegir ${requiredTeamSize} jugadores.`);
          render();
        } else if (canSelectForAssassin) {
          state.selectedTarget = p.id;
          render();
        }
      },
    }, [
      el('span', { class: `seat-dot${p.connected ? '' : ' off'}` }),
      avatarBadge(meta?.avatarId, true),
      el('span', { class: 'seat-name', text: p.name }),
      el('div', { class: 'seat-badges' }, [
        p.id === game.leaderPlayerId ? el('span', { title: 'Líder', text: '👑' }) : null,
        p.id === game.adminPlayerId ? el('span', { title: 'Administrador', text: '⚖' }) : null,
        votedTeam || votedMission ? el('span', { title: 'Voto emitido', text: '✓' }) : null,
      ]),
    ]);
    stage.appendChild(seat);
  });

  // Contextual Action Panel
  const actionChildren = [];
  if (game.phase === 'TEAM_PROPOSAL') {
    if (isLeader) {
      actionChildren.push(el('h3', { text: `Eres el Líder: elige ${requiredTeamSize} caballeros` }));
      actionChildren.push(el('p', { class: 'text-muted', text: `Seleccionados: ${state.selectedTeam.size}/${requiredTeamSize}. Pulsa sobre los asientos de la mesa.` }));
      actionChildren.push(el('button', {
        class: 'btn btn-primary btn-block',
        type: 'button',
        disabled: state.selectedTeam.size !== requiredTeamSize,
        text: 'Proponer equipo',
        onClick: () => send({ type: 'PROPOSE_TEAM', playerIds: [...state.selectedTeam] }, 'Equipo propuesto.'),
      }));
    } else {
      const leaderName = game.players.find((p) => p.id === game.leaderPlayerId)?.name || 'Líder';
      actionChildren.push(el('h3', { text: `Esperando a ${leaderName}` }));
      actionChildren.push(el('p', { class: 'text-muted', text: `Debe elegir ${requiredTeamSize} caballeros para la misión ${game.missionNumber}.` }));
    }
  } else if (game.phase === 'TEAM_VOTE_RESULT') {
    const names = game.proposedTeam.map((id) => game.players.find((p) => p.id === id)?.name || id).join(', ');
    actionChildren.push(el('h3', { text: 'Votación del equipo propuesto' }));
    actionChildren.push(el('p', { class: 'text-secondary', text: `Equipo: ${names}` }));
    if (game.teamVoteMode === 'ADMIN') {
      if (isAdmin) {
        actionChildren.push(el('p', { class: 'text-muted', text: 'Votación online deshabilitada: registra el resultado de la mesa.' }));
        actionChildren.push(el('div', { class: 'row' }, [
          el('button', { class: 'btn btn-good', type: 'button', text: 'Aprobado', onClick: () => send({ type: 'RECORD_TEAM_VOTE', approved: true }) }),
          el('button', { class: 'btn btn-evil', type: 'button', text: 'Rechazado', onClick: () => send({ type: 'RECORD_TEAM_VOTE', approved: false }) }),
        ]));
      } else {
        actionChildren.push(el('p', { class: 'text-muted', text: 'Esperando a que el administrador registre el resultado.' }));
      }
    } else {
      const alreadyVoted = game.teamVoteProgress?.votedPlayerIds?.includes(myPlayerId);
      const countTxt = `${game.teamVoteProgress?.votedPlayerIds?.length ?? 0}/${game.playerCount} votos`;
      actionChildren.push(el('p', { class: 'text-muted', text: countTxt }));
      if (alreadyVoted) {
        actionChildren.push(el('span', { class: 'badge badge-ready', text: 'Has votado. Esperando al resto…' }));
      } else {
        actionChildren.push(el('div', { class: 'row' }, [
          el('button', { class: 'btn btn-good', type: 'button', text: 'Aprobar equipo', onClick: () => send({ type: 'SUBMIT_TEAM_VOTE', approve: true }, 'Voto registrado.') }),
          el('button', { class: 'btn btn-evil', type: 'button', text: 'Rechazar equipo', onClick: () => send({ type: 'SUBMIT_TEAM_VOTE', approve: false }, 'Voto registrado.') }),
        ]));
      }
    }
  } else if (game.phase === 'MISSION_VOTING') {
    const progress = game.missionVoteProgress;
    actionChildren.push(el('h3', { text: `Misión ${game.missionNumber} en curso` }));
    actionChildren.push(el('p', { class: 'text-muted', text: `Votos secretos recibidos: ${progress?.votedPlayerIds?.length ?? 0}/${progress?.totalMembers ?? game.proposedTeam.length}` }));
    if (isOnTeam) {
      const alreadyVoted = progress?.votedPlayerIds?.includes(myPlayerId);
      if (alreadyVoted) {
        actionChildren.push(el('span', { class: 'badge badge-ready', text: 'Tu carta ha sido depositada en secreto.' }));
      } else {
        actionChildren.push(el('div', { class: 'row' }, [
          el('button', { class: 'btn btn-good', type: 'button', text: 'Votar Éxito', onClick: () => send({ type: 'SUBMIT_MISSION_VOTE', vote: 'SUCCESS' }, 'Carta enviada.') }),
          mySide === 'EVIL'
            ? el('button', { class: 'btn btn-evil', type: 'button', text: 'Sabotear (Fracaso)', onClick: () => send({ type: 'SUBMIT_MISSION_VOTE', vote: 'FAIL' }, 'Carta enviada.') })
            : null,
        ]));
      }
    } else {
      actionChildren.push(el('p', { class: 'text-muted', text: 'No participas en esta misión. Espera el recuento.' }));
    }
    const allVoted = progress && progress.votedPlayerIds.length === progress.totalMembers;
    if (allVoted && isAdmin) {
      actionChildren.push(el('button', {
        class: 'btn btn-primary btn-block mt-1',
        type: 'button',
        text: 'Mezclar y comenzar revelación',
        onClick: () => send({ type: 'BEGIN_MISSION_REVEAL' }),
      }));
    }
  } else if (game.phase === 'MISSION_REVEAL' && game.missionReveal) {
    const { revealedCards, remainingCards } = game.missionReveal;
    actionChildren.push(el('h3', { text: 'Revelación anónima' }));
    const deck = el('div', { class: 'reveal-deck' });
    revealedCards.forEach((card) => {
      deck.appendChild(
        el('div', { class: 'quest-card flipped' }, [
          el('div', { class: 'quest-card-inner' }, [
            el('div', { class: 'quest-card-face quest-card-back', text: '♛' }),
            el('div', { class: `quest-card-face quest-card-front ${card === 'SUCCESS' ? 'success' : 'fail'}`, text: card === 'SUCCESS' ? 'ÉXITO' : 'FRACASO' }),
          ]),
        ]),
      );
    });
    for (let i = 0; i < remainingCards; i++) {
      deck.appendChild(
        el('div', { class: 'quest-card' }, [
          el('div', { class: 'quest-card-inner' }, [
            el('div', { class: 'quest-card-face quest-card-back', text: '♛' }),
            el('div', { class: 'quest-card-face quest-card-front', text: '?' }),
          ]),
        ]),
      );
    }
    actionChildren.push(deck);
    if (isAdmin) {
      if (remainingCards > 0) {
        actionChildren.push(el('button', {
          class: 'btn btn-primary btn-block',
          type: 'button',
          text: `Revelar siguiente carta (${remainingCards} ocultas)`,
          onClick: () => send({ type: 'REVEAL_NEXT_MISSION_CARD' }),
        }));
      } else {
        actionChildren.push(el('button', {
          class: 'btn btn-primary btn-block',
          type: 'button',
          text: 'Resolver misión y avanzar',
          onClick: () => send({ type: 'RESOLVE_REVEALED_MISSION' }),
        }));
      }
    }
  } else if (game.phase === 'ASSASSINATION') {
    actionChildren.push(el('h3', { text: '¡Fase del Asesino!' }));
    if (myRole === 'ASSASSIN') {
      const targetName = game.players.find((p) => p.id === state.selectedTarget)?.name;
      actionChildren.push(el('p', { class: 'text-secondary', text: 'Selecciona en la mesa al jugador del Bien que crees que es Merlín.' }));
      actionChildren.push(el('button', {
        class: 'btn btn-evil btn-block',
        type: 'button',
        disabled: !state.selectedTarget,
        text: targetName ? `Asesinar a ${targetName}` : 'Elige un objetivo en la mesa',
        onClick: () => send({ type: 'ASSASSINATE', targetPlayerId: state.selectedTarget }),
      }));
    } else {
      actionChildren.push(el('p', { class: 'text-muted', text: 'El Bien logró 3 misiones, pero el Asesino aún puede arrebatar la victoria señalando a Merlín.' }));
    }
  }

  // Last resolved online team vote banner
  const lastVoteBox = game.lastTeamVote
    ? el('div', { class: 'panel-subtle mt-2' }, [
        el('div', { class: 'row-between' }, [
          el('strong', { text: `Última votación (M${game.lastTeamVote.missionNumber}·P${game.lastTeamVote.proposalNumber})` }),
          el('span', { class: `badge ${game.lastTeamVote.approved ? 'badge-ready' : 'badge-offline'}`, text: game.lastTeamVote.approved ? 'Aprobado' : 'Rechazado' }),
        ]),
        el('div', { class: 'row mt-1' }, Object.entries(game.lastTeamVote.votes).map(([pid, ok]) => {
          const name = game.players.find((p) => p.id === pid)?.name || pid;
          return el('span', { class: `badge ${ok ? 'badge-good' : 'badge-evil'}`, text: `${name}: ${ok ? 'Sí' : 'No'}` });
        })),
      ])
    : null;

  return el('section', { class: 'game-layout' }, [
    el('div', { class: 'panel' }, [
      el('div', { class: 'game-top-bar' }, [
        el('div', { class: 'reject-track' }, [
          el('span', { text: `Rechazos: ${game.failedTeamProposals}/5` }),
          ...[0, 1, 2, 3, 4].map((i) => el('span', { class: `reject-pip${i < game.failedTeamProposals ? ' active' : ''}` })),
        ]),
        canClaimAdmin
          ? el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: 'Asumir administración', onClick: () => send({ type: 'CLAIM_TEMPORARY_ADMIN' }) })
          : null,
      ]),
      missionTrack,
      stage,
      el('div', { class: 'panel-parchment stack' }, actionChildren),
      lastVoteBox,
    ]),

    el('aside', { class: 'stack' }, [
      el('div', { class: 'panel' }, [
        el('h4', { text: 'Tu carta secreta' }),
        el('div', { class: 'mt-1' }, renderRoleCard()),
      ]),
      el('div', { class: 'panel stack' }, [
        el('div', { class: 'row-between' }, [
          el('h4', { text: 'Registro público' }),
          isAdmin && game.phase !== 'FINISHED' && game.phase !== 'CANCELLED'
            ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Cancelar partida', onClick: () => send({ type: 'CANCEL_GAME' }) })
            : null,
        ]),
        el('div', { class: 'event-log' }, [...log].reverse().map((item) => el('div', { class: 'log-item', text: item.message }))),
      ]),
    ]),
  ]);
}

function renderFinishedGame(board) {
  const { room, game, log } = board;
  const winnerGood = game.winner === 'GOOD';
  const targetName = game.assassinationTargetId ? game.players.find((p) => p.id === game.assassinationTargetId)?.name : null;

  return el('section', { class: 'stack' }, [
    el('div', { class: `victory-banner ${winnerGood ? 'good' : 'evil'}` }, [
      el('h2', { style: 'font-size:clamp(1.8rem,4vw,2.6rem)', text: game.phase === 'CANCELLED' ? 'Partida cancelada' : winnerGood ? '¡Victoria del Bien!' : '¡Victoria del Mal!' }),
      targetName
        ? el('p', { class: 'text-secondary mt-1', text: `El Asesino señaló a ${targetName}: ${game.assassinationCorrect ? '¡Era Merlín!' : 'No era Merlín.'}` })
        : null,
      el('div', { class: 'hero-actions mt-3' }, [
        el('button', {
          class: 'btn btn-primary',
          type: 'button',
          text: 'Volver al menú principal',
          onClick: async () => {
            closeRoomStream();
            state.board = null;
            await refreshMenuData();
            state.view = 'menu';
            render();
          },
        }),
      ]),
    ]),

    game.finalRoles
      ? el('div', { class: 'panel' }, [
          el('h3', { text: 'Revelación de identidades' }),
          el('table', { class: 'data-table mt-2' }, [
            el('thead', {}, el('tr', {}, [el('th', { text: 'Jugador' }), el('th', { text: 'Personaje' }), el('th', { text: 'Bando' })])),
            el('tbody', {}, game.finalRoles.map((r) => {
              const p = game.players.find((x) => x.id === r.playerId);
              const meta = state.meta?.roles?.[r.role];
              const isGood = meta?.side === 'GOOD';
              return el('tr', {}, [
                el('td', { text: p?.name || r.playerId }),
                el('td', { text: meta?.name || r.role }),
                el('td', {}, el('span', { class: `badge ${isGood ? 'badge-good' : 'badge-evil'}`, text: isGood ? 'El Bien' : 'El Mal' })),
              ]);
            })),
          ]),
        ])
      : null,

    el('div', { class: 'panel' }, [
      el('h3', { text: `Resumen de la sala ${room.roomCode}` }),
      el('div', { class: 'event-log mt-2' }, [...log].reverse().map((item) => el('div', { class: 'log-item', text: item.message }))),
    ]),
  ]);
}

function render() {
  renderHeader();
  if (state.view === 'loading') {
    appRoot.replaceChildren(el('div', { class: 'panel', style: 'max-width:340px;margin:80px auto;text-align:center', text: 'Entrando en Camelot…' }));
    return;
  }
  if (state.view === 'landing') {
    appRoot.replaceChildren(renderLanding());
    return;
  }
  if (state.view === 'auth') {
    appRoot.replaceChildren(renderAuth());
    return;
  }
  if (state.view === 'menu') {
    appRoot.replaceChildren(renderMenu());
    return;
  }
  if (state.view === 'profile') {
    appRoot.replaceChildren(renderProfile());
    return;
  }
  if (state.view === 'room' && state.board) {
    const phase = state.board.game?.phase;
    if (!state.board.game) appRoot.replaceChildren(renderLobby(state.board));
    else if (phase === 'FINISHED' || phase === 'CANCELLED') appRoot.replaceChildren(renderFinishedGame(state.board));
    else appRoot.replaceChildren(renderActiveGame(state.board));
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.view === 'room' && state.board?.room?.roomId) {
    api.getBoard(state.board.room.roomId).then((b) => {
      state.board = b;
      render();
    }).catch(() => {});
  }
});

async function bootstrap() {
  try {
    state.meta = await api.metaRoles();
  } catch { /* non-fatal */ }
  try {
    const me = await api.me();
    state.user = me.user;
    await refreshMenuData();
    let savedRoomId = null;
    try {
      savedRoomId = sessionStorage.getItem('avalon_active_room_id');
    } catch { /* ignore */ }
    if (savedRoomId && state.rooms.some((r) => r.roomId === savedRoomId && (r.status === 'LOBBY' || r.status === 'ACTIVE'))) {
      await enterRoom(savedRoomId);
      return;
    }
    state.view = 'menu';
  } catch {
    state.view = 'landing';
  }
  render();
}

void bootstrap();
