import type { RoomId } from '../../model/room';

export interface RoomsSwept {
  /** Spiele, die nach Ablauf der Reconnect-Frist abgebrochen wurden. */
  readonly aborted: readonly RoomId[];
  /** Räume, die aus dem Speicher entfernt wurden. */
  readonly deleted: readonly RoomId[];
}

export interface SweepRoomsPort {
  /** Ein Aufräumlauf über alle Räume; den Takt gibt der Composition Root vor. */
  sweepRooms(): Promise<RoomsSwept>;
}
