export interface AuthorizationPayload {
  ticketId?: string;
  accountId: string;
  timestamp: string;
  accessToken: string;
  playlist: string;
  buildId: string;
  region: string;
  customKey: string;
  
}
