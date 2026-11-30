import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { ClockPort } from './application/ports/outbound/clock.port';
import type { IdGeneratorPort } from './application/ports/outbound/id-generator.port';
import type { ShufflerPort } from './application/ports/outbound/shuffler.port';
import { createGameService } from './application/services/game-service';
import { createRoomService } from './application/services/room-service';
import { createRoomStore } from './application/services/room-store';
import { createRoomSweeper } from './application/services/room-sweeper';
import { createHealthRouter } from './adapters/inbound/http/health-router';
import { attachSocketIoAdapter } from './adapters/inbound/websocket/socket-io-adapter';
import { startSweepTimer, type SweepTimer } from './adapters/inbound/timer/sweep-timer';
import { createSocketIoServer } from './adapters/inbound/websocket/socket-io-server';
import { createCryptoIdGenerator } from './adapters/outbound/crypto-id-generator';
import { createCryptoShuffler } from './adapters/outbound/crypto-shuffler';
import { createInMemoryRoomRepository } from './adapters/outbound/in-memory-room-repository';
import { createSocketIoBroadcaster } from './adapters/outbound/socket-io-broadcaster';
import { systemClock } from './adapters/outbound/system-clock';
import type { Env } from './config/env';

/** Takt des Aufräumlaufs; die Reconnect-Frist wird damit auf wenige Sekunden genau geprüft. */
export const SWEEP_INTERVAL_MS = 5_000;

/** Austauschbare Abhängigkeiten, z. B. ein deterministischer Shuffler in Tests. */
export interface ServerOverrides {
  readonly shuffler?: ShufflerPort;
  readonly ids?: IdGeneratorPort;
  readonly clock?: ClockPort;
  readonly sweepIntervalMs?: number;
}

export interface BinokelServer {
  /** Liefert den tatsächlich gebundenen Port (relevant bei Port 0). */
  listen(port: number, host?: string): Promise<number>;
  /** Stoppt den Aufräumlauf, trennt alle Sockets und schließt den HTTP-Server. */
  close(): Promise<void>;
}

/** Verdrahtet Adapter, Services und Ports; enthält selbst keine Logik. */
export function createBinokelServer(
  env: Pick<Env, 'corsOrigins' | 'reconnectGraceMs' | 'roomTtlMs'>,
  overrides: ServerOverrides = {},
): BinokelServer {
  const clock = overrides.clock ?? systemClock;
  const app = express();
  app.disable('x-powered-by');
  app.use(createHealthRouter(clock));
  const httpServer = http.createServer(app);
  const io = createSocketIoServer(httpServer, env);

  const broadcaster = createSocketIoBroadcaster(io);
  const store = createRoomStore(createInMemoryRoomRepository(), clock);
  const games = createGameService({
    store,
    broadcaster,
    shuffler: overrides.shuffler ?? createCryptoShuffler(),
  });
  const rooms = createRoomService({
    store,
    ids: overrides.ids ?? createCryptoIdGenerator(),
    broadcaster,
    games,
    clock,
  });
  attachSocketIoAdapter(io, { rooms, moves: games });
  const sweeper = createRoomSweeper({
    store,
    games,
    broadcaster,
    clock,
    reconnectGraceMs: env.reconnectGraceMs,
    roomTtlMs: env.roomTtlMs,
  });

  let sweepTimer: SweepTimer | undefined;

  return {
    listen(port, host) {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          httpServer.off('error', reject);
          sweepTimer ??= startSweepTimer(sweeper, overrides.sweepIntervalMs ?? SWEEP_INTERVAL_MS);
          resolve((httpServer.address() as AddressInfo).port);
        });
      });
    },
    close() {
      sweepTimer?.stop();
      sweepTimer = undefined;
      return new Promise((resolve, reject) => {
        io.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
