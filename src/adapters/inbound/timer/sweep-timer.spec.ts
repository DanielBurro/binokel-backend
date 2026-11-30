import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomsSwept } from '../../../application/ports/inbound/sweep-rooms.port';
import { startSweepTimer } from './sweep-timer';

const nothing: RoomsSwept = { aborted: [], deleted: [] };

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('startSweepTimer', () => {
  it('räumt im Takt auf, bis er gestoppt wird', async () => {
    const sweepRooms = vi.fn(async () => nothing);
    const timer = startSweepTimer({ sweepRooms }, 1_000);

    await vi.advanceTimersByTimeAsync(999);
    expect(sweepRooms).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_001);
    expect(sweepRooms).toHaveBeenCalledTimes(3);

    timer.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sweepRooms).toHaveBeenCalledTimes(3);
  });

  it('überholt keinen noch laufenden Aufräumlauf', async () => {
    let finish: (swept: RoomsSwept) => void = () => undefined;
    const sweepRooms = vi.fn(() => new Promise<RoomsSwept>((resolve) => (finish = resolve)));
    const timer = startSweepTimer({ sweepRooms }, 1_000);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(sweepRooms).toHaveBeenCalledTimes(1);

    finish(nothing);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sweepRooms).toHaveBeenCalledTimes(2);
    timer.stop();
  });

  it('protokolliert Abbrüche und entfernte Räume, aber keine leeren Läufe', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sweepRooms = vi
      .fn<() => Promise<RoomsSwept>>()
      .mockResolvedValueOnce(nothing)
      .mockResolvedValueOnce({ aborted: ['ABCDEF'], deleted: ['GHJKMN', 'PQRSTU'] });
    const timer = startSweepTimer({ sweepRooms }, 1_000);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      '[Aufräumen] Abgebrochen: [ABCDEF], entfernt: [GHJKMN, PQRSTU]',
    );
    timer.stop();
  });

  it('läuft nach einem Fehler im nächsten Takt weiter', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sweepRooms = vi
      .fn<() => Promise<RoomsSwept>>()
      .mockRejectedValueOnce(new Error('kaputt'))
      .mockResolvedValue(nothing);
    const timer = startSweepTimer({ sweepRooms }, 1_000);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(errors).toHaveBeenCalledWith('[Aufräumen] Unerwarteter Fehler', expect.any(Error));
    expect(sweepRooms).toHaveBeenCalledTimes(2);
    timer.stop();
  });
});
