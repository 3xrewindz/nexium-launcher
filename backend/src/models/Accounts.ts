import DocumentModel from "../db/documentModel";

interface Stats {
  wins: number;
  kills: number;
  matchplayed: number;
}

export interface IAccounts {
  discordId?: string;
  accountId: string;
  athena: any;
  common_core: any;
  metadata: any;
  outpost0: any;
  theater0: any;
  collection_book_schematics0: any;
  collection_book_people0: any;
  banned: boolean;
  optOutOfPublicLeaderboards: boolean;
  accessToken: any;
  refreshToken: any;
  clientToken: any;
  stats: {
    solos: Stats;
    duos: Stats;
    squad: Stats;
    ltm: Stats;
  };
  profilerevision: number;
  baseRevision: number;
  RVN: number;
}

export default class Accounts extends DocumentModel {
  static collection = "Accounts";
}
