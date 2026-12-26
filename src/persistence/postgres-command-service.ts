import { createHash, randomInt } from 'node:crypto';
import { canonicalJsonStringify } from '../game/canonical-json';
import {
  AuthenticatedActor,
  CommandEnvelope,
  PublicGameDTO,
  applyAuthorizedCommand,
  toPublicGameDTO,
} from '../game/server-contracts';
import { PgPoolLike, PostgresGameCommandAdapter } from './postgres-game-command-adapter';

export function computeEnvelopeHashHex(envelope: CommandEnvelope): string {
  return createHash('sha256').update(canonicalJsonStringify(envelope), 'utf8').digest('hex');
}

function secureRandomUnit(): number {
  return randomInt(0, 0x100000000) / 0x100000000;
}

/**
 * Production composition around PostgresGameCommandAdapter using canonical
 * SHA-256 hashing, CSPRNG shuffling, and strict PublicGameDTO projection.
 */
export class PostgresCommandService {
  private readonly adapter: PostgresGameCommandAdapter;

  constructor(pool: PgPoolLike, private readonly random: () => number = secureRandomUnit) {
    this.adapter = new PostgresGameCommandAdapter(pool);
  }

  async execute(roomId: string, actor: AuthenticatedActor, envelope: CommandEnvelope): Promise<PublicGameDTO> {
    const requestHashHex = computeEnvelopeHashHex(envelope);
    return this.adapter.execute<PublicGameDTO>({
      roomId,
      actor,
      envelope,
      requestHashHex,
      transition: (current, verifiedActor, env) => {
        const next = applyAuthorizedCommand(current, verifiedActor, env, this.random);
        return { next, response: toPublicGameDTO(next) };
      },
    });
  }
}
