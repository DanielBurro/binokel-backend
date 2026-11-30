import { awaitedSeats } from '../../domain/state/legal-intents';
import type { Room, RoomId } from '../model/room';
import type { SweepRoomsPort } from '../ports/inbound/sweep-rooms.port';
import type { ClockPort } from '../ports/outbound/clock.port';
import type { GameBroadcasterPort } from '../ports/outbound/game-broadcaster.port';
import type { GameService } from './game-service';
import type { RoomStore } from './room-store';

export interface RoomSweeperDeps {
  readonly store: RoomStore;
  readonly games: GameService;
  readonly broadcaster: GameBroadcasterPort;
  readonly clock: ClockPort;
  /** Studienarbeit FA-04: so lange bleibt ein getrennter Sitz für den Wiedereintritt reserviert. */
  readonly reconnectGraceMs: number;
  /** Sicherheitsnetz: Räume ohne jede Aktivität werden spätestens danach entfernt. */
  readonly roomTtlMs: number;
}

type Outcome = 'kept' | 'aborted' | 'deleted';

/**
 * Aufräumlauf (Studienarbeit FA-05 und FA-06, NFA-02). Jeder Raum wird unter seiner Sperre
 * geprüft, die Application selbst kennt keine Timer.
 *
 * - Ist ein Sitz, auf dessen Zug das Spiel wartet, länger als die Reconnect-Frist getrennt, wird
 *   das Spiel abgebrochen. Die Frist zählt ab der Trennung, auch wenn der Sitz erst später an
 *   die Reihe kommt. Getrennte Sitze, auf die niemand wartet, halten das Spiel nicht auf.
 * - Beendete und abgebrochene Spiele werden entfernt, sobald seit der letzten Aktivität die
 *   Reconnect-Frist abgelaufen ist. So sieht auch ein kurz Getrennter das Ergebnis noch.
 * - Jeder Raum ohne Aktivität seit `roomTtlMs` wird entfernt, auch eine Lobby.
 */
export function createRoomSweeper({
  store,
  games,
  broadcaster,
  clock,
  reconnectGraceMs,
  roomTtlMs,
}: RoomSweeperDeps): SweepRoomsPort {
  async function remove(room: Room): Promise<'deleted'> {
    for (const occupant of room.seats) {
      if (occupant !== null && occupant.connectionId !== null) {
        broadcaster.unsubscribe(occupant.connectionId, room.id);
      }
    }
    await store.delete(room.id);
    return 'deleted';
  }

  function graceExpired(room: Room, now: number): boolean {
    const { game } = room;
    if (game === null) return false;
    return awaitedSeats(game).some((seat) => {
      // Ab Spielstart sind alle Sitze belegt.
      const { disconnectedAt } = room.seats[seat]!;
      return disconnectedAt !== null && now - disconnectedAt >= reconnectGraceMs;
    });
  }

  async function sweep(room: Room): Promise<Outcome> {
    const now = clock.now();
    const idle = now - room.lastActivityAt;
    if (idle >= roomTtlMs) return remove(room);
    if (room.game?.phase === 'terminated') {
      return idle >= reconnectGraceMs ? remove(room) : 'kept';
    }
    if (!graceExpired(room, now)) return 'kept';
    await games.abortGame(room, 'PLAYER_LEFT');
    return 'aborted';
  }

  return {
    async sweepRooms() {
      const aborted: RoomId[] = [];
      const deleted: RoomId[] = [];
      for (const roomId of await store.roomIds()) {
        // Zwischen Auflistung und Sperre kann der Raum schon gelöscht worden sein.
        const outcome = await store.exclusive(roomId, async (room) =>
          room === undefined ? 'kept' : sweep(room),
        );
        if (outcome === 'aborted') aborted.push(roomId);
        if (outcome === 'deleted') deleted.push(roomId);
      }
      return { aborted, deleted };
    },
  };
}
