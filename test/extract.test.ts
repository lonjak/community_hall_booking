import { describe, expect, it } from "vitest";
import { extract, protocolAction, toDate, unwrap } from "../src/whatsapp/extract.js";
import { editNotice, msg, revokeNotice } from "./helpers/msg.js";

describe("extract", () => {
  it("reads plain and extended text, with quote and mentions", () => {
    expect(extract({ conversation: "hello" })).toMatchObject({ kind: "text", text: "hello" });
    const e = extract({
      extendedTextMessage: {
        text: "hi @60123",
        contextInfo: { stanzaId: "Q1", mentionedJid: ["60123@s.whatsapp.net"] },
      },
    });
    expect(e).toMatchObject({
      kind: "text",
      text: "hi @60123",
      quotedId: "Q1",
      mentioned: ["60123@s.whatsapp.net"],
    });
  });

  it("uses captions for media and records metadata without file bytes", () => {
    const e = extract({
      imageMessage: { caption: "venue photo", mimetype: "image/jpeg", fileLength: 2048 },
    });
    expect(e).toMatchObject({ kind: "image", text: "venue photo" });
    expect(e?.media).toMatchObject({ mimetype: "image/jpeg", size: 2048 });
    expect(extract({ videoMessage: { caption: "clip" } })?.kind).toBe("video");
  });

  it("separates voice notes from audio files and keeps document names searchable", () => {
    expect(extract({ audioMessage: { ptt: true } })?.kind).toBe("voice");
    expect(extract({ audioMessage: { ptt: false } })?.kind).toBe("audio");
    expect(extract({ documentMessage: { fileName: "invoice.pdf" } })).toMatchObject({
      kind: "document",
      text: "invoice.pdf",
    });
  });

  it("turns polls, locations and contacts into searchable text", () => {
    const poll = extract({
      pollCreationMessage: {
        name: "Lunch?",
        options: [{ optionName: "Nasi" }, { optionName: "Mee" }],
      },
    });
    expect(poll).toMatchObject({ kind: "poll", text: "Lunch? | Nasi | Mee" });
    expect(extract({ locationMessage: { name: "Dewan", address: "KL" } })?.text).toBe("Dewan, KL");
    expect(extract({ contactMessage: { displayName: "Aminah" } })).toMatchObject({
      kind: "contact",
      text: "Aminah",
    });
  });

  it("unwraps disappearing and view-once envelopes", () => {
    const wrapped = {
      ephemeralMessage: { message: { viewOnceMessage: { message: { conversation: "secret" } } } },
    };
    expect(unwrap(wrapped)).toEqual({ conversation: "secret" });
    expect(extract(wrapped)?.text).toBe("secret");
  });

  it("returns null for content it does not store", () => {
    expect(extract(null)).toBeNull();
    expect(extract({})).toBeNull();
  });

  it("converts unix seconds, including Long-like values", () => {
    expect(toDate(1700000000)?.toISOString()).toBe("2023-11-14T22:13:20.000Z");
    expect(toDate({ toNumber: () => 1700000000 })?.getTime()).toBe(1700000000_000);
    expect(toDate(undefined)).toBeNull();
  });
});

describe("protocolAction", () => {
  it("recognises delete-for-everyone and edits", () => {
    expect(protocolAction(revokeNotice("a@s.whatsapp.net", "M1"))).toMatchObject({
      type: "revoke",
      chatJid: "a@s.whatsapp.net",
      messageId: "M1",
    });
    expect(protocolAction(editNotice("a@s.whatsapp.net", "M1", "fixed"))).toMatchObject({
      type: "edit",
      messageId: "M1",
      newText: "fixed",
    });
  });

  it("ignores ordinary messages", () => {
    expect(protocolAction(msg({ id: "x", chat: "a@s.whatsapp.net", text: "hi" }))).toBeNull();
  });
});
