import { pool } from "./db/pool.js";

/** Wrap a tool handler so every call is recorded in audit_log. */
export function audited<A extends Record<string, unknown>, R>(
  tool: string,
  fn: (args: A) => Promise<R>,
) {
  return async (args: A): Promise<R> => {
    const accountId = typeof args.account === "string" ? args.account : null;
    try {
      const res = await fn(args);
      await pool
        .query("INSERT INTO audit_log(account_id,tool,args,outcome) VALUES($1,$2,$3,'ok')", [
          accountId,
          tool,
          JSON.stringify(args),
        ])
        .catch(() => {});
      return res;
    } catch (e) {
      await pool
        .query(
          "INSERT INTO audit_log(account_id,tool,args,outcome,detail) VALUES($1,$2,$3,'error',$4)",
          [accountId, tool, JSON.stringify(args), String(e)],
        )
        .catch(() => {});
      throw e;
    }
  };
}
