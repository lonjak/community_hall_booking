import { proto, type WAMessage } from "@whiskeysockets/baileys";

const now = () => Math.floor(Date.now() / 1000);

export interface MsgOpts {
  id: string;
  chat: string;
  text?: string;
  fromMe?: boolean;
  participant?: string;
  ago?: number; // seconds before now
  message?: proto.IMessage;
}

/** A minimal WAMessage as Baileys would deliver it. */
export function msg(o: MsgOpts): WAMessage {
  return {
    key: { remoteJid: o.chat, id: o.id, fromMe: !!o.fromMe, participant: o.participant },
    messageTimestamp: now() - (o.ago ?? 0),
    message: o.message ?? { conversation: o.text ?? "" },
  } as WAMessage;
}

export const T = proto.Message.ProtocolMessage.Type;

export const revokeNotice = (chat: string, targetId: string, ago = 0): WAMessage =>
  msg({
    id: `rev-${targetId}`,
    chat,
    ago,
    message: { protocolMessage: { type: T.REVOKE, key: { remoteJid: chat, id: targetId } } },
  });

export const editNotice = (chat: string, targetId: string, newText: string, ago = 0): WAMessage =>
  msg({
    id: `edit-${targetId}`,
    chat,
    ago,
    message: {
      protocolMessage: {
        type: T.MESSAGE_EDIT,
        key: { remoteJid: chat, id: targetId },
        editedMessage: { conversation: newText },
      },
    },
  });
