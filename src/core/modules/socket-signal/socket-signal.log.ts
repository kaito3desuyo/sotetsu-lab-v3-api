/**
 * socket への合図（broadcast の呼び出し）に失敗したときの warn の先頭の文言。
 * serverless.ts のログのメトリクスフィルター（アラーム）がこの文言で数えるので、変えるときは両方そろえる。
 * serverless.ts から読むので、依存の重い import は足さない。
 */
export const SOCKET_SIGNAL_FAILED_MESSAGE = 'socket への合図に失敗しました';
