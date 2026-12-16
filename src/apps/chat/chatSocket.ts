import {randomUUID} from "crypto";
import {Client, type Notification} from "pg";
import {Server, Socket} from "socket.io";
import {
  acquireChatConnection,
  CHAT_EVENT_CHANNEL,
  ChatMessage,
  countActiveChatConnections,
  findChatMessageById,
  findRecentChatMessages,
  insertChatMessageForConnection,
  MAX_CHAT_CONNECTIONS,
  notifyChatPresence,
  releaseChatConnection,
  renewChatConnections,
} from "./chatModel";

const CHAT_ROOM = "chat";
const HEARTBEAT_INTERVAL_MS = 15_000;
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
  "chat:membership-lost": (result: {message: string}) => void;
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

const parseClusterEvent = (
  payload: string | undefined,
):
  | {type: "presence"; origin: string}
  | {type: "message"; origin: string; messageId: string}
  | null => {
  if (!payload) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(payload);
    if (
      !isRecord(value) ||
      typeof value.origin !== "string" ||
      typeof value.type !== "string"
    ) {
      return null;
    }
    if (value.type === "presence") {
      return {type: "presence", origin: value.origin};
    }
    if (
      value.type === "message" &&
      typeof value.messageId === "string" &&
      /^[1-9]\d*$/.test(value.messageId)
    ) {
      return {
        type: "message",
        origin: value.origin,
        messageId: value.messageId,
      };
    }
    return null;
  } catch {
    return null;
  }
};

export const registerChatSocket = (io: ChatServer): void => {
  const instanceId = randomUUID();
  const joinedSockets = new Set<string>();
  const joiningSockets = new Set<string>();
  let listenerReady = false;
  let reconnectTimer: NodeJS.Timeout | undefined;
  let retryDelayMs = 1000;

  const emitPresence = (connected: number): void => {
    io.to(CHAT_ROOM).emit("chat:presence", {
      connected,
      maximum: MAX_CHAT_CONNECTIONS,
    });
  };

  const emitClusterNotification = async (
    notification: Notification,
  ): Promise<void> => {
    if (notification.channel !== CHAT_EVENT_CHANNEL) {
      return;
    }
    const event = parseClusterEvent(notification.payload);
    if (!event || event.origin === instanceId) {
      return;
    }

    if (event.type === "presence") {
      emitPresence(await countActiveChatConnections());
      return;
    }

    const item = await findChatMessageById(event.messageId);
    if (item) {
      io.to(CHAT_ROOM).emit("chat:message", item);
    }
  };

  const scheduleListenerReconnect = (): void => {
    if (reconnectTimer) {
      return;
    }
    const delay = retryDelayMs;
    retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void connectListener();
    }, delay);
  };

  const connectListener = async (): Promise<void> => {
    const connectionString =
      process.env.CHAT_LISTEN_DATABASE_URL?.trim() ||
      process.env.DATABASE_URL?.trim();
    if (!connectionString) {
      logDatabaseError(
        "チャット通知リスナーの接続先が設定されていません",
        new Error("Missing CHAT_LISTEN_DATABASE_URL or DATABASE_URL"),
      );
      scheduleListenerReconnect();
      return;
    }

    const client = new Client({connectionString});
    let failed = false;

    const handleFailure = (error: unknown): void => {
      if (failed) {
        return;
      }
      failed = true;
      listenerReady = false;
      logDatabaseError("チャット通知リスナーが切断されました", error);
      void client.end().catch((endError: unknown) => {
        logDatabaseError("チャット通知リスナーの終了に失敗しました", endError);
      });
      scheduleListenerReconnect();
    };

    client.on("error", handleFailure);
    try {
      await client.connect();
      await client.query(`LISTEN ${CHAT_EVENT_CHANNEL}`);
      if (failed) {
        return;
      }

      retryDelayMs = 1000;
      listenerReady = true;
      client.on("notification", (notification) => {
        void emitClusterNotification(notification).catch((error: unknown) => {
          logDatabaseError("チャットクラスタ通知の処理に失敗しました", error);
        });
      });

      try {
        emitPresence(await countActiveChatConnections());
        await notifyChatPresence(instanceId);
      } catch (error) {
        logDatabaseError("チャット参加状況の同期に失敗しました", error);
      }
    } catch (error) {
      handleFailure(error);
    }
  };

  const releaseLocalMembership = async (
    socketId: string,
    notifySocket?: Socket<
      ChatClientToServerEvents,
      ChatServerToClientEvents,
      Record<string, never>,
      Record<string, never>
    >,
  ): Promise<void> => {
    if (!joinedSockets.delete(socketId)) {
      return;
    }

    const socket = notifySocket ?? io.sockets.sockets.get(socketId);
    socket?.leave(CHAT_ROOM);

    try {
      emitPresence(await releaseChatConnection(instanceId, socketId));
    } catch (error) {
      logDatabaseError("チャット接続枠の解放に失敗しました", error);
    }
  };

  const heartbeat = async (): Promise<void> => {
    const socketIds = [...joinedSockets];
    if (socketIds.length === 0) {
      return;
    }

    try {
      const renewedIds = await renewChatConnections(instanceId, socketIds);
      const expiredIds = socketIds.filter((socketId) => !renewedIds.has(socketId));
      for (const socketId of expiredIds) {
        const socket = io.sockets.sockets.get(socketId);
        await releaseLocalMembership(socketId);
        socket?.emit("chat:membership-lost", {
          message: "チャットの参加枠を確認できませんでした。もう一度参加してください。",
        });
      }
    } catch (error) {
      logDatabaseError("チャット接続枠の更新に失敗しました", error);
    }
  };

  const heartbeatTimer = setInterval(() => {
    void heartbeat();
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();
  void connectListener();

  io.on("connection", (socket) => {
    socket.on("chat:join", async (ack) => {
      if (typeof ack !== "function") {
        return;
      }
      if (!listenerReady) {
        ack({
          success: false,
          code: "CHAT_COORDINATION_UNAVAILABLE",
          message: "チャットの共有接続を準備できません。時間をおいて再度お試しください。",
        });
        return;
      }
      if (joiningSockets.has(socket.id)) {
        ack({
          success: false,
          code: "JOIN_IN_PROGRESS",
          message: "チャットへの参加処理中です。",
        });
        return;
      }

      const alreadyJoined = joinedSockets.has(socket.id);
      joiningSockets.add(socket.id);
      try {
        let connected: number;
        if (alreadyJoined) {
          connected = await countActiveChatConnections();
        } else {
          const reservation = await acquireChatConnection(instanceId, socket.id);
          if (reservation === null) {
            ack({
              success: false,
              code: "ROOM_FULL",
              message: "チャットは満席です（最大5接続）。時間をおいて再度お試しください。",
            });
            return;
          }
          connected = reservation;
          if (!socket.connected) {
            await releaseChatConnection(instanceId, socket.id);
            return;
          }
          joinedSockets.add(socket.id);
          await socket.join(CHAT_ROOM);
          emitPresence(connected);
        }

        const items = await findRecentChatMessages();
        if (socket.connected && joinedSockets.has(socket.id)) {
          ack({
            success: true,
            items,
            presence: {connected, maximum: MAX_CHAT_CONNECTIONS},
          });
        }
      } catch (error) {
        logDatabaseError("チャット参加の処理に失敗しました", error);
        if (!alreadyJoined) {
          await releaseLocalMembership(socket.id, socket);
        }
        ack({
          success: false,
          code: "CHAT_COORDINATION_UNAVAILABLE",
          message: "チャットに参加できませんでした。接続状態を確認して再度お試しください。",
        });
      } finally {
        joiningSockets.delete(socket.id);
      }
    });

    socket.on("chat:send", async (payload, ack) => {
      if (typeof ack !== "function") {
        return;
      }
      if (!listenerReady) {
        ack({
          success: false,
          code: "CHAT_COORDINATION_UNAVAILABLE",
          message: "チャットの共有接続を準備できません。時間をおいて再度お試しください。",
        });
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
        const item = await insertChatMessageForConnection(
          instanceId,
          socket.id,
          validated.username,
          validated.message,
        );
        if (!item) {
          await releaseLocalMembership(socket.id, socket);
          socket.emit("chat:membership-lost", {
            message: "チャットの参加枠が期限切れです。もう一度参加してください。",
          });
          ack({
            success: false,
            code: "MEMBERSHIP_EXPIRED",
            message: "チャットの参加枠が期限切れです。もう一度参加してください。",
          });
          return;
        }
        io.to(CHAT_ROOM).emit("chat:message", item);
        ack({success: true, item});
      } catch (error) {
        logDatabaseError("チャット投稿の保存または配信に失敗しました", error);
        ack({
          success: false,
          code: "SAVE_FAILED",
          message: "投稿を保存・配信できませんでした。再接続後に履歴を確認してください。",
        });
      }
    });

    socket.on("disconnect", () => {
      void releaseLocalMembership(socket.id).catch((error: unknown) => {
        logDatabaseError("切断後のチャット接続枠解放に失敗しました", error);
      });
    });
  });
};
