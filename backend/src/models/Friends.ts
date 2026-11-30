import DocumentModel from "../db/documentModel";

export interface IFriends {
  accountId: string;
  friends: {
    accepted: Array<{ accountId: string; createdAt: string }>;
    incoming: Array<{ accountId: string; createdAt: string }>;
    outgoing: Array<{ accountId: string; createdAt: string }>;
    blocked: Array<{ accountId: string; createdAt: string }>;
  };
}

export default class Friends extends DocumentModel {
  static collection = "Friends";
}
