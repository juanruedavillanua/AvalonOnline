import { ServerResponse } from 'node:http';
import { RoomEvent } from '../rooms/types';

interface SseClient {
  id: number;
  roomId: string;
  userId: string;
  res: ServerResponse;
}

/**
 * Manages authenticated Server-Sent Events (SSE) streams per room with
 * multi-tab presence reference counting per (roomId, userId).
 * Only public room/game DTOs are broadcast; secrets are never pushed here.
 */
export class RoomEventHub {
  private nextClientId = 1;
  private readonly roomClients = new Map<string, Set<SseClient>>();
  private readonly userTabCounts = new Map<string, number>();

  addClient(args: {
    roomId: string;
    userId: string;
    res: ServerResponse;
    initialEvent: { id: string; event: string; data: unknown };
    onFirstConnect?: () => void;
    onLastDisconnect?: () => void;
  }): () => void {
    const { roomId, userId, res, initialEvent, onFirstConnect, onLastDisconnect } = args;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    const client: SseClient = { id: this.nextClientId++, roomId, userId, res };
    let set = this.roomClients.get(roomId);
    if (!set) {
      set = new Set();
      this.roomClients.set(roomId, set);
    }
    set.add(client);

    const userKey = `${roomId}:${userId}`;
    const prevCount = this.userTabCounts.get(userKey) ?? 0;
    this.userTabCounts.set(userKey, prevCount + 1);
    if (prevCount === 0 && onFirstConnect) {
      onFirstConnect();
    }

    this.writeEvent(res, initialEvent.id, initialEvent.event, initialEvent.data);

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      const roomSet = this.roomClients.get(roomId);
      if (roomSet) {
        roomSet.delete(client);
        if (roomSet.size === 0) this.roomClients.delete(roomId);
      }
      const cur = (this.userTabCounts.get(userKey) ?? 1) - 1;
      if (cur <= 0) {
        this.userTabCounts.delete(userKey);
        if (onLastDisconnect) onLastDisconnect();
      } else {
        this.userTabCounts.set(userKey, cur);
      }
      if (!res.writableEnded) {
        res.end();
      }
    };

    res.on('close', cleanup);
    res.on('error', cleanup);
    return cleanup;
  }

  broadcastRoomEvent(roomEvent: RoomEvent): void {
    const clients = this.roomClients.get(roomEvent.roomId);
    if (!clients || clients.size === 0) return;
    const revision = roomEvent.board.game?.revision ?? 0;
    const eventId = `${revision}:${Date.now()}`;
    const payload = {
      type: roomEvent.type,
      room: roomEvent.board.room,
      game: roomEvent.board.game,
      log: roomEvent.board.log,
    };
    for (const client of clients) {
      this.writeEvent(client.res, eventId, roomEvent.type, payload);
    }
  }

  sendKeepAliveAll(): void {
    for (const clients of this.roomClients.values()) {
      for (const client of clients) {
        if (!client.res.writableEnded) {
          client.res.write(': ping\n\n');
        }
      }
    }
  }

  getActiveConnectionCount(roomId?: string): number {
    if (roomId) return this.roomClients.get(roomId)?.size ?? 0;
    let total = 0;
    for (const set of this.roomClients.values()) total += set.size;
    return total;
  }

  closeAll(): void {
    for (const set of this.roomClients.values()) {
      for (const client of set) {
        if (!client.res.writableEnded) {
          client.res.end();
        }
      }
    }
    this.roomClients.clear();
    this.userTabCounts.clear();
  }

  private writeEvent(res: ServerResponse, id: string, event: string, data: unknown): void {
    if (res.writableEnded) return;
    try {
      res.write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // Connection dropped; 'close'/'error' listener will clean up.
    }
  }
}
