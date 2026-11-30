import type { ConnectionId, SessionId } from '../../model/room';

export interface DisconnectCommand {
  readonly sessionId: SessionId;
  readonly connectionId: ConnectionId;
}

export interface DisconnectPort {
  /**
   * Markiert den Sitz im laufenden Spiel als getrennt, sofern er noch an dieser Verbindung hängt.
   * In der Lobby wird der Sitz frei wie bei `leaveRoom`.
   */
  disconnect(command: DisconnectCommand): Promise<void>;
}
