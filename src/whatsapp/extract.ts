import { proto, type WAMessage } from "@whiskeysockets/baileys";

export type MessageKind =
  | "text"
  | "image"
  | "video"
  | "audio"
  | "voice"
  | "document"
  | "sticker"
  | "location"
  | "contact"
  | "poll"
  | "other";

export interface Extracted {
  kind: MessageKind;
  text: string | null;
  quotedId: string | null;
  mentioned: string[];
  media: Record<string, unknown> | null;
}

const WRAPPERS = [
  "ephemeralMessage",
  "viewOnceMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
  "documentWithCaptionMessage",
  "editedMessage",
] as const;

/** Strip the envelope messages (disappearing, view-once, edited) to reach the real content. */
export function unwrap(m: proto.IMessage | null | undefined): proto.IMessage | null {
  let cur = m ?? null;
  for (let i = 0; cur && i < 5; i++) {
    const w = WRAPPERS.find((k) => cur?.[k]?.message);
    if (!w) break;
    cur = cur[w]!.message!;
  }
  return cur;
}

const num = (v: unknown): number | null => {
  if (v == null) return null;
  if (typeof v === "number") return v;
  const l = v as { toNumber?: () => number };
  return typeof l.toNumber === "function" ? l.toNumber() : Number(v);
};

/** Unix seconds (number or Long) to a Date. */
export function toDate(ts: unknown): Date | null {
  const n = num(ts);
  return n && Number.isFinite(n) ? new Date(n * 1000) : null;
}

/** Pull the searchable text, type and metadata out of a message body. Pure; no I/O. */
export function extract(raw: proto.IMessage | null | undefined): Extracted | null {
  const m = unwrap(raw);
  if (!m) return null;

  const ctx =
    m.extendedTextMessage?.contextInfo ??
    m.imageMessage?.contextInfo ??
    m.videoMessage?.contextInfo ??
    m.audioMessage?.contextInfo ??
    m.documentMessage?.contextInfo ??
    m.stickerMessage?.contextInfo ??
    null;
  const base = {
    quotedId: ctx?.stanzaId ?? null,
    mentioned: ctx?.mentionedJid ?? [],
  };
  const media = (x: {
    mimetype?: string | null;
    fileLength?: unknown;
    fileName?: string | null;
    seconds?: number | null;
  }) => ({
    mimetype: x.mimetype ?? null,
    size: num(x.fileLength),
    fileName: x.fileName ?? null,
    seconds: x.seconds ?? null,
  });

  if (m.conversation != null) return { kind: "text", text: m.conversation, media: null, ...base };
  if (m.extendedTextMessage)
    return { kind: "text", text: m.extendedTextMessage.text ?? null, media: null, ...base };
  if (m.imageMessage)
    return {
      kind: "image",
      text: m.imageMessage.caption ?? null,
      media: media(m.imageMessage),
      ...base,
    };
  if (m.videoMessage)
    return {
      kind: "video",
      text: m.videoMessage.caption ?? null,
      media: media(m.videoMessage),
      ...base,
    };
  if (m.audioMessage)
    return {
      kind: m.audioMessage.ptt ? "voice" : "audio",
      text: null,
      media: media(m.audioMessage),
      ...base,
    };
  if (m.documentMessage)
    return {
      kind: "document",
      text: m.documentMessage.caption ?? m.documentMessage.fileName ?? null,
      media: media(m.documentMessage),
      ...base,
    };
  if (m.stickerMessage)
    return { kind: "sticker", text: null, media: media(m.stickerMessage), ...base };
  const loc = m.locationMessage ?? m.liveLocationMessage;
  if (loc) {
    const label = [
      (loc as proto.Message.ILocationMessage).name,
      (loc as proto.Message.ILocationMessage).address,
    ]
      .filter(Boolean)
      .join(", ");
    return {
      kind: "location",
      text: label || `${loc.degreesLatitude},${loc.degreesLongitude}`,
      media: null,
      ...base,
    };
  }
  if (m.contactMessage)
    return { kind: "contact", text: m.contactMessage.displayName ?? null, media: null, ...base };
  const poll = m.pollCreationMessage ?? m.pollCreationMessageV2 ?? m.pollCreationMessageV3;
  if (poll) {
    const opts = (poll.options ?? []).map((o) => o.optionName).filter(Boolean);
    return {
      kind: "poll",
      text: [poll.name, ...opts].filter(Boolean).join(" | "),
      media: null,
      ...base,
    };
  }
  return null;
}

export interface ProtocolAction {
  type: "revoke" | "edit";
  chatJid: string;
  messageId: string;
  newText?: string | null;
  at: Date | null;
}

/** Recognise "delete for everyone" and "edit" notices, which refer to an earlier message. */
export function protocolAction(msg: WAMessage): ProtocolAction | null {
  const p = unwrap(msg.message)?.protocolMessage ?? msg.message?.protocolMessage;
  if (!p?.key?.id) return null;
  const chatJid = p.key.remoteJid ?? msg.key.remoteJid;
  if (!chatJid) return null;
  const T = proto.Message.ProtocolMessage.Type;
  if (p.type === T.REVOKE) {
    return { type: "revoke", chatJid, messageId: p.key.id, at: toDate(msg.messageTimestamp) };
  }
  if (p.type === T.MESSAGE_EDIT) {
    const ex = extract(p.editedMessage);
    return {
      type: "edit",
      chatJid,
      messageId: p.key.id,
      newText: ex?.text ?? null,
      at: toDate(p.timestampMs ? Number(num(p.timestampMs)) / 1000 : msg.messageTimestamp),
    };
  }
  return null;
}
