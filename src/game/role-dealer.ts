/**
 * Avalon Online — pure role dealing, presets, metadata, and room code helpers.
 * No Node/browser dependencies: callers pass a cryptographically secure RNG
 * returning values in [0, 1) (e.g., () => crypto.randomInt(0, 2**32) / 2**32).
 */

import { RoleAssignment, RoleId, RuleError, Side, getSideCounts, shuffle, validateRoleSetup } from './rules';

export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;

export interface RoleSelectionOptions {
  usePercival?: boolean;
  useMorgana?: boolean;
  useMordred?: boolean;
  useOberon?: boolean;
}

export interface RoleMetadata {
  id: RoleId;
  side: Side;
  name: string;
  shortTitle: string;
  description: string;
  specialRule: string;
}

/** Spanish role metadata (initial language; keyed by RoleId for future i18n). */
export const ROLE_METADATA_ES: Record<RoleId, RoleMetadata> = {
  MERLIN: {
    id: 'MERLIN',
    side: 'GOOD',
    name: 'Merlín',
    shortTitle: 'Vidente del Bien',
    description: 'Conoce a los agentes del Mal (excepto Mordred y Oberón). Guía al Bien sin delatarte.',
    specialRule: 'Si el Asesino te identifica al final tras 3 misiones exitosas, el Mal gana.',
  },
  PERCIVAL: {
    id: 'PERCIVAL',
    side: 'GOOD',
    name: 'Percival',
    shortTitle: 'Protector de Merlín',
    description: 'Ve a Merlín y, si está en la partida, a Morgana, sin saber quién es quién.',
    specialRule: 'Debe deducir quién es el verdadero Merlín y ayudar a protegerlo.',
  },
  LOYAL_SERVANT: {
    id: 'LOYAL_SERVANT',
    side: 'GOOD',
    name: 'Leal de Arturo',
    shortTitle: 'Caballero Leal',
    description: 'Sirve fielmente al rey Arturo. No conoce identidades secretas.',
    specialRule: 'En las misiones solo puede votar Éxito.',
  },
  ASSASSIN: {
    id: 'ASSASSIN',
    side: 'EVIL',
    name: 'Asesino',
    shortTitle: 'Verdugo de Mordred',
    description: 'Conoce al resto del Mal (excepto Oberón). Puede sabotear misiones.',
    specialRule: 'Si el Bien logra 3 misiones exitosas, dispone de un último intento para asesinar a Merlín.',
  },
  MORGANA: {
    id: 'MORGANA',
    side: 'EVIL',
    name: 'Morgana',
    shortTitle: 'Hechicera Engañosa',
    description: 'Conoce al resto del Mal (excepto Oberón) y aparece como Merlín ante Percival.',
    specialRule: 'Crea confusión sobre la identidad real de Merlín.',
  },
  MORDRED: {
    id: 'MORDRED',
    side: 'EVIL',
    name: 'Mordred',
    shortTitle: 'Señor de las Sombras',
    description: 'Conoce al resto del Mal (excepto Oberón) y permanece oculto para Merlín.',
    specialRule: 'Merlín no puede verte como jugador del Mal.',
  },
  OBERON: {
    id: 'OBERON',
    side: 'EVIL',
    name: 'Oberón',
    shortTitle: 'Mal Solitario',
    description: 'Pertenece al Mal, pero no conoce a sus aliados ni ellos lo conocen.',
    specialRule: 'Merlín tampoco te ve. Puedes votar Fracaso en las misiones.',
  },
  MINION_OF_MORDRED: {
    id: 'MINION_OF_MORDRED',
    side: 'EVIL',
    name: 'Esbirro de Mordred',
    shortTitle: 'Siervo del Mal',
    description: 'Conoce al resto del Mal (excepto Oberón) y trabaja para sabotear las misiones.',
    specialRule: 'Puede votar Éxito o Fracaso en las misiones.',
  },
};

export interface RolePreset {
  id: string;
  label: string;
  description: string;
  options: RoleSelectionOptions;
}

export const RECOMMENDED_PRESETS: Record<number, RolePreset[]> = {
  5: [
    { id: 'classic', label: 'Clásico', description: 'Merlín, Asesino, 2 Leales y 1 Esbirro.', options: {} },
    { id: 'percival-morgana', label: 'Percival + Morgana', description: 'Añade intriga entre Percival, Merlín y Morgana.', options: { usePercival: true, useMorgana: true } },
  ],
  6: [
    { id: 'classic', label: 'Clásico', description: 'Merlín, Asesino, 3 Leales y 1 Esbirro.', options: {} },
    { id: 'percival-morgana', label: 'Percival + Morgana', description: 'Equilibrio clásico con Percival y Morgana.', options: { usePercival: true, useMorgana: true } },
  ],
  7: [
    { id: 'percival-morgana', label: 'Percival + Morgana', description: 'Recomendado para 7 jugadores.', options: { usePercival: true, useMorgana: true } },
    { id: 'mordred-intrigue', label: 'Con Mordred', description: 'Percival, Morgana y Mordred oculto ante Merlín.', options: { usePercival: true, useMorgana: true, useMordred: true } },
    { id: 'oberon-chaos', label: 'Con Oberón', description: 'Percival, Morgana y Oberón desconocido para todos.', options: { usePercival: true, useMorgana: true, useOberon: true } },
  ],
  8: [
    { id: 'percival-morgana', label: 'Percival + Morgana', description: 'Recomendado para 8 jugadores.', options: { usePercival: true, useMorgana: true } },
    { id: 'mordred-intrigue', label: 'Con Mordred', description: 'Percival, Morgana y Mordred.', options: { usePercival: true, useMorgana: true, useMordred: true } },
  ],
  9: [
    { id: 'full-mordred', label: 'Percival + Morgana + Mordred', description: 'Configuración estratégica completa para 9.', options: { usePercival: true, useMorgana: true, useMordred: true } },
  ],
  10: [
    { id: 'full-table', label: 'Mesa Completa', description: 'Todos los personajes especiales activos.', options: { usePercival: true, useMorgana: true, useMordred: true, useOberon: true } },
    { id: 'no-oberon', label: 'Sin Oberón', description: 'Percival, Morgana y Mordred con un Esbirro.', options: { usePercival: true, useMorgana: true, useMordred: true } },
  ],
};

/** Builds and validates a complete role list for the requested player count. */
export function buildRoleList(playerCount: number, options: RoleSelectionOptions = {}): RoleId[] {
  const { good, evil } = getSideCounts(playerCount);
  const goodRoles: RoleId[] = ['MERLIN'];
  const evilRoles: RoleId[] = ['ASSASSIN'];

  if (options.usePercival) goodRoles.push('PERCIVAL');
  if (options.useMorgana) evilRoles.push('MORGANA');
  if (options.useMordred) evilRoles.push('MORDRED');
  if (options.useOberon) evilRoles.push('OBERON');

  if (goodRoles.length > good) {
    throw new RuleError(`Demasiados personajes especiales del Bien para ${playerCount} jugadores.`);
  }
  if (evilRoles.length > evil) {
    throw new RuleError(`Demasiados personajes especiales del Mal para ${playerCount} jugadores.`);
  }

  while (goodRoles.length < good) goodRoles.push('LOYAL_SERVANT');
  while (evilRoles.length < evil) evilRoles.push('MINION_OF_MORDRED');

  const roles = [...goodRoles, ...evilRoles];
  validateRoleSetup(playerCount, roles);
  return roles;
}

/**
 * Randomly assigns validated roles to player IDs using Fisher-Yates.
 * Caller must supply a CSPRNG returning values in [0, 1).
 */
export function dealRoles(
  playerIds: readonly string[],
  roles: readonly RoleId[],
  random: () => number,
): RoleAssignment[] {
  if (!Array.isArray(playerIds) || playerIds.length < 5 || playerIds.length > 10) {
    throw new RuleError('La partida necesita entre 5 y 10 jugadores.');
  }
  if (new Set(playerIds).size !== playerIds.length) {
    throw new RuleError('Hay identificadores de jugador duplicados.');
  }
  validateRoleSetup(playerIds.length, [...roles]);
  const shuffledRoles = shuffle(roles, random);
  return playerIds.map((playerId, index) => ({ playerId, role: shuffledRoles[index] }));
}

export function pickInitialLeaderIndex(playerCount: number, random: () => number): number {
  getSideCounts(playerCount);
  const value = random();
  if (!Number.isFinite(value) || value < 0 || value >= 1) {
    throw new RuleError('La fuente aleatoria debe devolver valores entre 0 (incluido) y 1 (excluido).');
  }
  return Math.floor(value * playerCount);
}

/** Generates a 6-character room code matching DB constraint ^[A-HJ-NP-Z2-9]{6}$. */
export function generateRoomCode(random: () => number): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) {
      throw new RuleError('La fuente aleatoria debe devolver valores entre 0 (incluido) y 1 (excluido).');
    }
    code += ROOM_CODE_ALPHABET[Math.floor(value * ROOM_CODE_ALPHABET.length)];
  }
  return code;
}
