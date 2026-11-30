import DocumentModel from "../db/documentModel";

export interface IExchangeCodes {
  accountId: string;
  exchange_code: string;
  creatingClientId: string;
  expiresAt: string | Date;
}

export default class ExchangeCodes extends DocumentModel {
  static collection = "ExchangeCodes";
}
