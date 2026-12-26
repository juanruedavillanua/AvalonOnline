// Centralised Spanish UI dictionary (ready to add more locales later).
export const LOCALE_ES = {
  appName: 'ÁVALON ONLINE',
  tagline: 'Intriga, lealtad y traición en la Mesa Redonda',
  playNow: 'Jugar ahora',
  login: 'Iniciar sesión',
  register: 'Registrarse',
  logout: 'Cerrar sesión',
  rulesTitle: 'Guía rápida de Ávalon',
  phases: {
    LOBBY: 'Sala de espera',
    READY: 'Preparados',
    TEAM_PROPOSAL: 'Propuesta de equipo',
    TEAM_VOTE_RESULT: 'Votación del equipo',
    MISSION_VOTING: 'Ejecución de la misión',
    MISSION_REVEAL: 'Revelación de cartas',
    ASSASSINATION: 'Intento del Asesino',
    FINISHED: 'Partida finalizada',
    CANCELLED: 'Partida cancelada',
  },
  sides: {
    GOOD: 'El Bien',
    EVIL: 'El Mal',
  },
  avatars: {
    'knight-blue': { label: 'Caballero Azul', icon: '🛡' },
    'knight-gold': { label: 'Paladín Dorado', icon: '⚔' },
    sorceress: { label: 'Hechicera', icon: '✦' },
    assassin: { label: 'Asesino', icon: '🗡' },
    king: { label: 'Rey', icon: '♛' },
    druid: { label: 'Druida', icon: '⚶' },
    sentinel: { label: 'Centinela', icon: '◈' },
    raven: { label: 'Cuervo', icon: '❖' },
  },
  missionCount: {
    5: [2, 3, 2, 3, 3],
    6: [2, 3, 4, 3, 4],
    7: [2, 3, 3, 4, 4],
    8: [3, 4, 4, 5, 5],
    9: [3, 4, 4, 5, 5],
    10: [3, 4, 4, 5, 5],
  },
  endedReasons: {
    MISSIONS_EVIL: 'Tres misiones fracasadas',
    FIVE_REJECTIONS: 'Cinco equipos rechazados consecutivos',
    ASSASSINATION_SUCCESS: 'El Asesino identificó a Merlín',
    ASSASSINATION_FAILED: 'El Asesino falló su objetivo',
  },
};

export const t = LOCALE_ES;
