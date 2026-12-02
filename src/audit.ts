import { pool } from "./db/pool.js";

/** Wrap a tool handler so every call is recorded in audit_log. */
export function audited<A extends Record<string, unknown>, R>(
  tool: string,
  fn: (args: A) => Promise<R>,
  /** Argument names whose values are logged as their length only, e.g. search words. */
  redact: string[] = [],
) {
  return async (args: A): Promise<R> => {
    const accountId = typeof args.account === "string" ? args.account : null;
    const logged = JSON.stringify(
      Object.fromEntries(
        Object.entries(args).map(([k, v]) =>
          redact.includes(k) && typeof v === "string" ? [k, `[${v.length} chars]`] : [k, v],
        ),
      ),
    );
    try {
      const res = await fn(args);
      await pool
        .query("INSERT INTO audit_log(account_id,tool,args,outcome) VALUES($1,$2,$3,'ok')", [
          accountId,
          tool,
          logged,
        ])
        .catch(() => {});
      return res;
    } catch (e) {
      await pool
        .query(
          "INSERT INTO audit_log(account_id,tool,args,outcome,detail) VALUES($1,$2,$3,'error',$4)",
          [accountId, tool, logged, String(e)],
        )
        .catch(() => {});
      throw e;
    }
  };
}
