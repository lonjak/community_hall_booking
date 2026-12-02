import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from "@whiskeysockets/baileys";
import { pool } from "../db/pool.js";

const ser = (v: unknown) => JSON.stringify(v, BufferJSON.replacer);
const de = (s: string) => JSON.parse(s, BufferJSON.reviver);

/** Baileys auth state persisted in Postgres, scoped per account. */
export async function usePgAuthState(accountId: string) {
  const row = await pool.query(
    "SELECT value FROM wa_auth WHERE account_id=$1 AND category='creds' AND key_id='creds'",
    [accountId],
  );
  const creds: AuthenticationCreds = row.rows[0] ? de(row.rows[0].value) : initAuthCreds();

  const state: AuthenticationState = {
    creds,
    keys: {
      get: async (type, ids) => {
        const out: { [id: string]: SignalDataTypeMap[typeof type] } = {};
        if (!ids.length) return out;
        const r = await pool.query(
          "SELECT key_id, value FROM wa_auth WHERE account_id=$1 AND category=$2 AND key_id = ANY($3)",
          [accountId, type, ids],
        );
        for (const { key_id, value } of r.rows) {
          let v = de(value);
          if (type === "app-state-sync-key" && v)
            v = proto.Message.AppStateSyncKeyData.fromObject(v);
          out[key_id] = v;
        }
        return out;
      },
      set: async (data) => {
        for (const [category, entries] of Object.entries(data)) {
          for (const [id, value] of Object.entries(entries ?? {})) {
            if (value == null) {
              await pool.query(
                "DELETE FROM wa_auth WHERE account_id=$1 AND category=$2 AND key_id=$3",
                [accountId, category, id],
              );
            } else {
              await pool.query(
                `INSERT INTO wa_auth(account_id,category,key_id,value) VALUES($1,$2,$3,$4)
                 ON CONFLICT (account_id,category,key_id) DO UPDATE SET value=EXCLUDED.value`,
                [accountId, category, id, ser(value)],
              );
            }
          }
        }
      },
    },
  };

  const saveCreds = async () => {
    await pool.query(
      `INSERT INTO wa_auth(account_id,category,key_id,value) VALUES($1,'creds','creds',$2)
       ON CONFLICT (account_id,category,key_id) DO UPDATE SET value=EXCLUDED.value`,
      [accountId, ser(state.creds)],
    );
  };

  return { state, saveCreds };
}
