import type { Room, RoomId, SessionId } from '../../model/room';

/** Asynchron, damit eine spätere persistente Implementierung die Services nicht ändert. */
export interface RoomRepositoryPort {
  get(roomId: RoomId): Promise<Room | undefined>;
  /** IDs aller Räume, z. B. für den Aufräumlauf. */
  listIds(): Promise<readonly RoomId[]>;
  findBySession(sessionId: SessionId): Promise<Room | undefined>;
  save(room: Room): Promise<void>;
  delete(roomId: RoomId): Promise<void>;
}
