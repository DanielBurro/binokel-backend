import type { SweepRoomsPort } from '../../../application/ports/inbound/sweep-rooms.port';

export interface SweepTimer {
  stop(): void;
}

/**
 * Treibt den Aufräumlauf im festen Takt an. Den Timer hält dieser Inbound-Adapter, die
 * Application bleibt frei davon. Ein noch laufender Aufräumlauf wird nicht überholt, und der
 * Timer hält den Prozess nicht am Leben.
 */
export function startSweepTimer(port: SweepRoomsPort, intervalMs: number): SweepTimer {
  let sweeping = false;

  async function sweep(): Promise<void> {
    if (sweeping) return;
    sweeping = true;
    try {
      const { aborted, deleted } = await port.sweepRooms();
      if (aborted.length > 0 || deleted.length > 0) {
        console.log(
          `[Aufräumen] Abgebrochen: [${aborted.join(', ')}], entfernt: [${deleted.join(', ')}]`,
        );
      }
    } catch (error) {
      console.error('[Aufräumen] Unerwarteter Fehler', error);
    } finally {
      sweeping = false;
    }
  }

  const timer = setInterval(() => void sweep(), intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
