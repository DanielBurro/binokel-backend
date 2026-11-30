import { describe, expect, it } from 'vitest';
import { NO_SPECIAL_RULES, type GameConfig } from '../../domain/config/game-config';
import type { PlayerIntent } from '../../domain/state/intents';
import {
  createRecordingBroadcaster,
  createTestServices,
  TEST_RECONNECT_GRACE_MS,
  TEST_ROOM_TTL_MS,
  type BroadcastMessage,
} from '../../test/fakes';
import { createRoomSweeper } from './room-sweeper';

const config: GameConfig = {
  playerCount: 3,
  deckSize: 40,
  specialRules: NO_SPECIAL_RULES,
  mode: 'classic',
};

const nothing = { aborted: [], deleted: [] };

/** Raum ROOM01 mit den gegebenen Spielern; voll ist Geber 0, Vorhand 1 und Sitz 2 am Zug. */
async function room(playerNames: readonly string[] = ['Anna', 'Ben', 'Cem']) {
  const services = createTestServices();
  const sessions: string[] = [];
  for (const [seat, displayName] of playerNames.entries()) {
    const connectionId = `conn-${seat}`;
    const result =
      seat === 0
        ? await services.rooms.createRoom({ displayName, config, connectionId })
        : await services.rooms.joinRoom({ roomId: 'ROOM01', displayName, connectionId });
    if (!result.ok) throw new Error(result.code);
    sessions.push(result.sessionId);
  }
  services.messages.length = 0;
  const current = () => services.repository.rooms.get('ROOM01');
  const disconnect = (seat: number) =>
    services.rooms.disconnect({ sessionId: sessions[seat], connectionId: `conn-${seat}` });
  const move = async (seat: number, intent: PlayerIntent) => {
    const result = await services.games.executeMove({
      sessionId: sessions[seat],
      expectedVersion: current()!.game!.version,
      intent,
    });
    if (!result.ok) throw new Error(result.code);
  };
  return { ...services, sessions, current, disconnect, move };
}

const unsubscribed = (messages: BroadcastMessage[]) =>
  messages.flatMap((message) => (message.kind === 'unsubscribe' ? [message.connectionId] : []));

describe('RoomSweeper', () => {
  describe('Reconnect-Frist', () => {
    it('bricht ab, wenn der Sitz am Zug die Frist über getrennt bleibt', async () => {
      const { sweeper, clock, current, disconnect, messages } = await room();
      await disconnect(2);
      clock.advance(TEST_RECONNECT_GRACE_MS - 1);

      await expect(sweeper.sweepRooms()).resolves.toEqual(nothing);
      expect(current()!.game).toMatchObject({ phase: 'bidding' });

      clock.advance(1);
      messages.length = 0;
      await expect(sweeper.sweepRooms()).resolves.toEqual({ aborted: ['ROOM01'], deleted: [] });
      expect(current()!.game).toMatchObject({ phase: 'terminated', abortReason: 'PLAYER_LEFT' });
      expect(messages).toContainEqual({
        kind: 'gameEvents',
        roomId: 'ROOM01',
        batch: { version: 2, events: [{ type: 'gameAborted', reason: 'PLAYER_LEFT' }] },
      });
      expect(
        messages.flatMap((message) =>
          message.kind === 'playerView' ? [message.connectionId] : [],
        ),
      ).toEqual(['conn-0', 'conn-1']);
    });

    it('lässt das Spiel weiterlaufen, solange niemand auf den getrennten Sitz wartet', async () => {
      const { sweeper, clock, current, disconnect } = await room();
      await disconnect(0);
      clock.advance(TEST_RECONNECT_GRACE_MS);

      await expect(sweeper.sweepRooms()).resolves.toEqual(nothing);
      expect(current()!.game).toMatchObject({ phase: 'bidding', version: 1 });
    });

    it('bricht sofort ab, wenn ein längst getrennter Sitz an die Reihe kommt', async () => {
      const { sweeper, clock, current, disconnect, move } = await room();
      await disconnect(0);
      clock.advance(TEST_RECONNECT_GRACE_MS);
      await sweeper.sweepRooms();

      // Sitz 2 passt, danach ist Sitz 0 am Zug; die Frist läuft seit der Trennung.
      await move(2, { type: 'pass' });

      await expect(sweeper.sweepRooms()).resolves.toEqual({ aborted: ['ROOM01'], deleted: [] });
      expect(current()!.game).toMatchObject({ phase: 'terminated' });
    });

    it('beginnt die Frist nach einem Wiedereintritt neu', async () => {
      const { sweeper, clock, current, disconnect, rooms, sessions } = await room();
      await disconnect(2);
      clock.advance(TEST_RECONNECT_GRACE_MS - 1);
      await rooms.resumeSession({ sessionId: sessions[2], connectionId: 'conn-neu' });
      clock.advance(TEST_RECONNECT_GRACE_MS - 1);

      await expect(sweeper.sweepRooms()).resolves.toEqual(nothing);
      expect(current()!.game).toMatchObject({ phase: 'bidding' });
    });

    it('wartet in der Abrechnung nur auf Sitze, die noch nicht bestätigt haben', async () => {
      const { sweeper, clock, current, disconnect, move } = await room();
      await move(2, { type: 'pass' });
      await move(0, { type: 'pass' });
      await move(1, { type: 'takeDabb' });
      const hand = current()!.game!.round!.hands[1];
      await move(1, { type: 'discardToDabb', cardIds: hand.slice(0, 4).map((card) => card.id) });
      await move(1, { type: 'declare', trump: 'herz', mode: 'abgehen' });
      await move(2, { type: 'submitMelds', meldIds: [] });
      await move(0, { type: 'submitMelds', meldIds: [] });
      await move(1, { type: 'readyForNextRound' });
      await disconnect(1);
      clock.advance(TEST_RECONNECT_GRACE_MS);

      await expect(sweeper.sweepRooms()).resolves.toEqual(nothing);

      await disconnect(0);
      clock.advance(TEST_RECONNECT_GRACE_MS);
      await expect(sweeper.sweepRooms()).resolves.toEqual({ aborted: ['ROOM01'], deleted: [] });
      expect(current()!.game).toMatchObject({ phase: 'terminated' });
    });
  });

  describe('Aufräumen', () => {
    it('entfernt ein beendetes Spiel, sobald seit der letzten Aktivität die Frist abgelaufen ist', async () => {
      const { sweeper, clock, current, rooms, sessions, messages } = await room();
      await rooms.leaveRoom({ sessionId: sessions[1] });
      clock.advance(TEST_RECONNECT_GRACE_MS - 1);

      await expect(sweeper.sweepRooms()).resolves.toEqual(nothing);

      clock.advance(1);
      messages.length = 0;
      await expect(sweeper.sweepRooms()).resolves.toEqual({ aborted: [], deleted: ['ROOM01'] });
      expect(current()).toBeUndefined();
      // Nur noch verbundene Sitze werden abgemeldet.
      expect(unsubscribed(messages)).toEqual(['conn-0', 'conn-2']);
      await expect(
        rooms.resumeSession({ sessionId: sessions[0], connectionId: 'x' }),
      ).resolves.toEqual({ ok: false, code: 'SESSION_NOT_FOUND' });
    });

    it('entfernt ein abgebrochenes Spiel erst nach einer weiteren Frist', async () => {
      const { sweeper, clock, disconnect } = await room();
      await disconnect(2);
      clock.advance(TEST_RECONNECT_GRACE_MS);
      await sweeper.sweepRooms();

      clock.advance(TEST_RECONNECT_GRACE_MS - 1);
      await expect(sweeper.sweepRooms()).resolves.toEqual(nothing);
      clock.advance(1);
      await expect(sweeper.sweepRooms()).resolves.toEqual({ aborted: [], deleted: ['ROOM01'] });
    });

    it('entfernt Räume ohne Aktivität nach ROOM_TTL_MS, auch eine Lobby', async () => {
      const { sweeper, clock, current, messages } = await room(['Anna', 'Ben']);
      clock.advance(TEST_ROOM_TTL_MS - 1);

      await expect(sweeper.sweepRooms()).resolves.toEqual(nothing);
      expect(current()).toBeDefined();

      clock.advance(1);
      await expect(sweeper.sweepRooms()).resolves.toEqual({ aborted: [], deleted: ['ROOM01'] });
      expect(current()).toBeUndefined();
      expect(unsubscribed(messages)).toEqual(['conn-0', 'conn-1']);
    });

    it('entfernt auch ein laufendes Spiel ohne Aktivität nach ROOM_TTL_MS', async () => {
      const { sweeper, clock, current } = await room();
      clock.advance(TEST_ROOM_TTL_MS);

      await expect(sweeper.sweepRooms()).resolves.toEqual({ aborted: [], deleted: ['ROOM01'] });
      expect(current()).toBeUndefined();
    });

    it('überspringt Räume, die vor ihrer Sperre schon gelöscht wurden', async () => {
      const { store, games, clock } = await room(['Anna']);
      const { broadcaster } = createRecordingBroadcaster();
      const sweeper = createRoomSweeper({
        store: { ...store, roomIds: async () => ['GELOESCHT', 'ROOM01'] },
        games,
        broadcaster,
        clock,
        reconnectGraceMs: TEST_RECONNECT_GRACE_MS,
        roomTtlMs: TEST_ROOM_TTL_MS,
      });

      await expect(sweeper.sweepRooms()).resolves.toEqual(nothing);
    });
  });
});
