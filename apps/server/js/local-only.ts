// ホストPCの外から繋いできた接続には許さない呼び出し。端末に入力できる接続はシェルの全権を持つので、
// これは守るための線引きではなく、外から止めて起動し直せなくなる事故を防ぐためのもの

import type { Handler } from "../../../packages/protocol/src/rpc";

/** ホストPCの外から繋いできた接続から呼ばれたら断る`handler` */
export function localOnly(
  method: string,
  handler: Handler,
  isRemote: (conn: number) => boolean,
): Handler {
  return (params, context) => {
    if (isRemote(context.conn)) {
      throw new Error(`${method} is only allowed from the host PC`);
    }
    return handler(params, context);
  };
}
