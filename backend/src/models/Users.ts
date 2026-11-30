import DocumentModel from "../db/documentModel";

export interface IUser {
  discordId?: string;
  accountId: string;
  email: string;
  username: string;
  password: string;
  banned: boolean;
  hasFL: boolean;
}

/** Game account credentials. Mirrors the original Sirius "Users" collection. */
export default class Users extends DocumentModel {
  static collection = "Users";
}
