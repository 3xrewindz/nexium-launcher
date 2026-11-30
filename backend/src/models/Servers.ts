import DocumentModel from "../db/documentModel";

export interface IServer {
  sessionId: string;
  serverPort: string;
  serverAddress: string;
  buildId: string;
  isMatchJoinable: boolean;
  region: string;
  playerCount: number;
  customKey: string;
  playlist: string;
  maxPlayerAmount?: number;
}

export default class Servers extends DocumentModel {
  static collection = "Servers";
}
