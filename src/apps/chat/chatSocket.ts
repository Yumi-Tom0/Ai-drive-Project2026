import {Server} from "socket.io";
import {ChatMessage, findRecentChatMessages, insertChatMessage} from "./chatModel";

const CHAT_ROOM = "chat";
const MAX_CONNECTIONS = 5;
const MAX_USERNAME_LENGTH = 30;
const MAX_MESSAGE_LENGTH = 1000;

type ChatPresence = {
  connected: number;
  maximum: number;
};

type ChatJoinResponse =
  | {success: true; items: ChatMessage[]; presence: ChatPresence}
  | {success: false; code: string; message: string};

type ChatSendResponse =
  | {success: true; item: ChatMessage}
  | {success: false; code: string; message: string};

type ChatClientToServerEvents = {
  "chat:join": (ack?: (response: ChatJoinResponse) => void) => void;
  "chat:send": (
    payload: unknown,
    ack?: (response: ChatSendResponse) => void,
  ) => void;
};

type ChatServerToClientEvents = {
  "chat:message": (message: ChatMessage) => void;
  "chat:presence": (presence: ChatPresence) => void;
};

type ChatServer = Server<
  ChatClientToServerEvents,
  ChatServerToClientEvents,
  Record<string, never>,
  Record<string, never>
>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const validateMessage = (
  payload: unknown,
):
  | {success: true; username: string; message: string}
  | {success: false; message: string} => {
  if (!isRecord(payload)) {
    return {success: false, message: "投稿データの形式が不正です"};
  }
  if (typeof payload.username !== "string" || typeof payload.message !== "string") {
    return {success: false, message: "名前とコメントを入力してください"};
  }

  const username = payload.username.trim();
  const message = payload.message.trim();
  const usernameLength = Array.from(username).length;
  const messageLength = Array.from(message).length;
  if (usernameLength < 1 || usernameLength > MAX_USERNAME_LENGTH) {
    return {success: false, message: "名前は1〜30文字で入力してください"};
  }
  if (messageLength < 1 || messageLength > MAX_MESSAGE_LENGTH) {
    return {success: false, message: "コメントは1〜1,000文字で入力してください"};
  }

  return {success: true, username, message};
};

const logDatabaseError = (operation: string, error: unknown): void => {
  console.error(operation, {
    name: error instanceof Error ? error.name : "UnknownError",
  });
};

export const registerChatSocket = (io: ChatServer): void => {
  const joinedSockets = new Set<string>();

  const broadcastPresence = (): void => {
    io.to(CHAT_ROOM).emit("chat:presence", {
      connected: joinedSockets.size,
      maximum: MAX_CONNECTIONS,
    });
  };

  io.on("connection", (socket) => {
    socket.on("chat:join", async (ack) => {
      if (typeof ack !== "function") {
        return;
      }

      const alreadyJoined = joinedSockets.has(socket.id);
      if (!alreadyJoined && joinedSockets.size >= MAX_CONNECTIONS) {
        ack({
          success: false,
          code: "ROOM_FULL",
          message: "チャットは満席です（最大5接続）。時間をおいて再度お試しください。",
        });
        return;
      }

      if (!alreadyJoined) {
        joinedSockets.add(socket.id);
        socket.join(CHAT_ROOM);
        broadcastPresence();
      }

      try {
        const items = await findRecentChatMessages();
        if (socket.connected && joinedSockets.has(socket.id)) {
          ack({
            success: true,
            items,
            presence: {
              connected: joinedSockets.size,
              maximum: MAX_CONNECTIONS,
            },
          });
        }
      } catch (error) {
        logDatabaseError("チャット履歴の取得に失敗しました", error);
        if (joinedSockets.delete(socket.id)) {
          socket.leave(CHAT_ROOM);
          broadcastPresence();
        }
        ack({
          success: false,
          code: "HISTORY_FETCH_FAILED",
          message: "履歴を読み込めませんでした。接続状態を確認して再参加してください。",
        });
      }
    });

    socket.on("chat:send", async (payload, ack) => {
      if (typeof ack !== "function") {
        return;
      }
      if (!joinedSockets.has(socket.id)) {
        ack({
          success: false,
          code: "NOT_JOINED",
          message: "チャットに参加してから投稿してください。",
        });
        return;
      }

      const validated = validateMessage(payload);
      if (!validated.success) {
        ack({
          success: false,
          code: "INVALID_INPUT",
          message: validated.message,
        });
        return;
      }

      try {
        const item = await insertChatMessage(
          validated.username,
          validated.message,
        );
        io.to(CHAT_ROOM).emit("chat:message", item);
        ack({success: true, item});
      } catch (error) {
        logDatabaseError("チャット投稿の保存に失敗しました", error);
        ack({
          success: false,
          code: "SAVE_FAILED",
          message: "投稿を保存できませんでした。内容を保ったまま再接続後に履歴を確認してください。",
        });
      }
    });

    socket.on("disconnect", () => {
      if (joinedSockets.delete(socket.id)) {
        broadcastPresence();
      }
    });
  });
};
