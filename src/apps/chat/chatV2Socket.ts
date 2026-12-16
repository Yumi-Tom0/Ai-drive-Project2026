import {randomBytes, scrypt as scryptCallback, timingSafeEqual} from "crypto";
import {promisify} from "util";
import {Client, type Notification} from "pg";
import {Server} from "socket.io";
import {
  CHAT_V2_EVENT_CHANNEL,
  ChatV2Message,
  ChatV2Room,
  claimChatV2Seat,
  cleanExpiredChatV2Data,
  createChatV2Room,
  findChatV2Message,
  findChatV2Room,
  findRecentChatV2Messages,
  getChatV2RoomPresence,
  insertChatV2Message,
  leaveChatV2Seat,
  listChatV2Rooms,
  MAX_CHAT_V2_ROOMS,
  MAX_CHAT_V2_SEATS,
  renewChatV2Seats,
} from "./chatV2Model";

const scrypt = promisify(scryptCallback);
const MAX_USERNAME_LENGTH = 30;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_ROOM_NAME_LENGTH = 50;
const MAX_PASSWORD_LENGTH = 128;
const HEARTBEAT_INTERVAL_MS = 15_000;
const ROOM_CLEANUP_INTERVAL_MS = 15_000;
const SOCKET_ROOM_PREFIX = "chat-v2-room:";

type ChatV2Presence = {
  connected: number;
  maximum: number;
};

type Failure = {success: false; code: string; message: string};
type RoomListResponse =
  | {success: true; items: ChatV2Room[]}
  | Failure;
type CreateRoomResponse =
  | {success: true; item: ChatV2Room}
  | Failure;
type JoinRoomResponse =
  | {
      success: true;
      room: ChatV2Room;
      seatToken: string;
      items: ChatV2Message[];
      presence: ChatV2Presence;
    }
  | Failure;
type BasicResponse = {success: true} | Failure;
type SendResponse =
  | {success: true; item: ChatV2Message}
  | Failure;

type ChatV2ClientToServerEvents = {
  "chat-v2:rooms:list": (ack?: (response: RoomListResponse) => void) => void;
  "chat-v2:room:create": (
    payload: unknown,
    ack?: (response: CreateRoomResponse) => void,
  ) => void;
  "chat-v2:room:join": (
    payload: unknown,
    ack?: (response: JoinRoomResponse) => void,
  ) => void;
  "chat-v2:room:leave": (
    payload: unknown,
    ack?: (response: BasicResponse) => void,
  ) => void;
  "chat-v2:message:send": (
    payload: unknown,
    ack?: (response: SendResponse) => void,
  ) => void;
};

type ChatV2ServerToClientEvents = {
  "chat-v2:message": (message: ChatV2Message) => void;
  "chat-v2:presence": (presence: ChatV2Presence) => void;
  "chat-v2:rooms-updated": () => void;
  "chat-v2:membership-lost": (result: {message: string}) => void;
};

type ChatV2Server = Server<
  ChatV2ClientToServerEvents,
  ChatV2ServerToClientEvents,
  Record<string, never>,
  Record<string, never>
>;

type ActiveSeat = {
  roomId: string;
  seatToken: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPositiveId = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9]\d*$/.test(value);

const normalizeText = (
  value: unknown,
  minLength: number,
  maxLength: number,
): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim();
  const length = Array.from(normalized).length;
  return length >= minLength && length <= maxLength ? normalized : null;
};

const validateRoomPayload = (
  payload: unknown,
):
  | {
      success: true;
      name: string;
      password: string;
      durationMinutes: number;
    }
  | {success: false; message: string} => {
  if (!isRecord(payload)) {
    return {success: false, message: "ルーム情報の形式が不正です"};
  }

  const name = normalizeText(payload.name, 1, MAX_ROOM_NAME_LENGTH);
  const password = payload.password;
  const durationMinutes = payload.durationMinutes;
  if (!name) {
    return {success: false, message: "ルーム名は1〜50文字で入力してください"};
  }
  if (
    typeof password !== "string" ||
    Array.from(password).length < 1 ||
    Array.from(password).length > MAX_PASSWORD_LENGTH
  ) {
    return {success: false, message: "パスワードは1〜128文字で入力してください"};
  }
  if (
    typeof durationMinutes !== "number" ||
    !Number.isInteger(durationMinutes) ||
    durationMinutes < 1 ||
    durationMinutes > 60
  ) {
    return {success: false, message: "有効時間は1〜60分で指定してください"};
  }
  return {success: true, name, password, durationMinutes};
};

const validateMessage = (
  payload: unknown,
):
  | {success: true; username: string; message: string}
  | {success: false; message: string} => {
  if (!isRecord(payload)) {
    return {success: false, message: "投稿データの形式が不正です"};
  }
  const username = normalizeText(
    payload.username,
    1,
    MAX_USERNAME_LENGTH,
  );
  const message = normalizeText(
    payload.message,
    1,
    MAX_MESSAGE_LENGTH,
  );
  if (!username) {
    return {success: false, message: "名前は1〜30文字で入力してください"};
  }
  if (!message) {
    return {success: false, message: "コメントは1〜1,000文字で入力してください"};
  }
  return {success: true, username, message};
};

const makePasswordHash = async (password: string): Promise<string> => {
  const salt = randomBytes(16);
  const hash = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
};

const verifyPassword = async (
  password: string,
  storedHash: string,
): Promise<boolean> => {
  const [algorithm, saltHex, hashHex] = storedHash.split("$");
  if (
    algorithm !== "scrypt" ||
    !saltHex ||
    !hashHex ||
    !/^[0-9a-f]+$/i.test(saltHex) ||
    !/^[0-9a-f]+$/i.test(hashHex)
  ) {
    throw new Error("Stored chat room password hash is invalid");
  }
  const expected = Buffer.from(hashHex, "hex");
  const actual = (await scrypt(
    password,
    Buffer.from(saltHex, "hex"),
    expected.length,
  )) as Buffer;
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};

const logDatabaseError = (operation: string, error: unknown): void => {
  console.error(operation, {
    name: error instanceof Error ? error.name : "UnknownError",
  });
};

const parseClusterEvent = (
  payload: string | undefined,
):
  | {type: "rooms-updated"; origin: string}
  | {type: "room-presence"; origin: string; roomId: string}
  | {
      type: "room-message";
      origin: string;
      roomId: string;
      messageId: string;
    }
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
    if (value.type === "rooms-updated") {
      return {type: value.type, origin: value.origin};
    }
    if (
      value.type === "room-presence" &&
      isPositiveId(value.roomId)
    ) {
      return {type: value.type, origin: value.origin, roomId: value.roomId};
    }
    if (
      value.type === "room-message" &&
      isPositiveId(value.roomId) &&
      isPositiveId(value.messageId)
    ) {
      return {
        type: value.type,
        origin: value.origin,
        roomId: value.roomId,
        messageId: value.messageId,
      };
    }
    return null;
  } catch {
    return null;
  }
};

const socketRoom = (roomId: string): string => `${SOCKET_ROOM_PREFIX}${roomId}`;

export const registerChatV2Socket = (io: ChatV2Server): void => {
  const instanceId = randomBytes(16).toString("hex");
  const activeSeats = new Map<string, ActiveSeat>();
  const joiningSockets = new Set<string>();
  let listenerReady = false;
  let reconnectTimer: NodeJS.Timeout | undefined;
  let retryDelayMs = 1000;

  const emitRoomPresence = async (roomId: string): Promise<void> => {
    const connected = await getChatV2RoomPresence(roomId);
    io.to(socketRoom(roomId)).emit("chat-v2:presence", {
      connected,
      maximum: MAX_CHAT_V2_SEATS,
    });
  };

  const handleNotification = async (
    notification: Notification,
  ): Promise<void> => {
    if (notification.channel !== CHAT_V2_EVENT_CHANNEL) {
      return;
    }
    const event = parseClusterEvent(notification.payload);
    if (
      !event ||
      (event.origin === instanceId && event.type === "room-message")
    ) {
      return;
    }
    if (event.type === "rooms-updated") {
      io.emit("chat-v2:rooms-updated");
      return;
    }
    if (event.type === "room-presence") {
      await emitRoomPresence(event.roomId);
      io.emit("chat-v2:rooms-updated");
      return;
    }
    const message = await findChatV2Message(event.roomId, event.messageId);
    if (message) {
      io.to(socketRoom(event.roomId)).emit("chat-v2:message", message);
    }
  };

  let connectListener: () => Promise<void>;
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

  connectListener = async (): Promise<void> => {
    const connectionString =
      process.env.CHAT_LISTEN_DATABASE_URL?.trim() ||
      process.env.DATABASE_URL?.trim();
    if (!connectionString) {
      logDatabaseError(
        "チャットV2通知リスナーの接続先が設定されていません",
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
      logDatabaseError("チャットV2通知リスナーが切断されました", error);
      void client.end().catch((endError: unknown) => {
        logDatabaseError("チャットV2通知リスナーの終了に失敗しました", endError);
      });
      scheduleListenerReconnect();
    };

    client.on("error", handleFailure);
    try {
      await client.connect();
      await client.query(`LISTEN ${CHAT_V2_EVENT_CHANNEL}`);
      if (failed) {
        return;
      }
      retryDelayMs = 1000;
      listenerReady = true;
      client.on("notification", (notification) => {
        void handleNotification(notification).catch((error: unknown) => {
          logDatabaseError("チャットV2クラスタ通知の処理に失敗しました", error);
        });
      });
      io.emit("chat-v2:rooms-updated");
    } catch (error) {
      handleFailure(error);
    }
  };

  const heartbeat = async (): Promise<void> => {
    const entries = [...activeSeats.entries()];
    if (entries.length === 0) {
      return;
    }
    const renewed = await renewChatV2Seats(
      instanceId,
      entries.map(([socketId, seat]) => ({
        roomId: seat.roomId,
        socketId,
        seatToken: seat.seatToken,
      })),
    );
    for (const [socketId, seat] of entries) {
      if (!renewed.has(`${seat.roomId}:${socketId}`)) {
        activeSeats.delete(socketId);
        const socket = io.sockets.sockets.get(socketId);
        socket?.leave(socketRoom(seat.roomId));
        socket?.emit("chat-v2:membership-lost", {
          message: "ルームの期限または参加席が終了しました。",
        });
        await emitRoomPresence(seat.roomId);
        io.emit("chat-v2:rooms-updated");
      }
    }
  };

  const heartbeatTimer = setInterval(() => {
    void heartbeat().catch((error: unknown) => {
      logDatabaseError("チャットV2参加席の更新に失敗しました", error);
    });
    void cleanExpiredChatV2Data(instanceId).catch((error: unknown) => {
      logDatabaseError("期限切れチャットV2ルームの削除に失敗しました", error);
    });
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();
  void connectListener();

  io.on("connection", (socket) => {
    socket.on("chat-v2:rooms:list", async (ack) => {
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
      try {
        ack({success: true, items: await listChatV2Rooms()});
      } catch (error) {
        logDatabaseError("チャットV2ルーム一覧の取得に失敗しました", error);
        ack({
          success: false,
          code: "ROOM_LIST_FAILED",
          message: "ルーム一覧を取得できませんでした。",
        });
      }
    });

    socket.on("chat-v2:room:create", async (payload, ack) => {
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
      const validated = validateRoomPayload(payload);
      if (!validated.success) {
        ack({success: false, code: "INVALID_INPUT", message: validated.message});
        return;
      }

      try {
        const passwordHash = await makePasswordHash(validated.password);
        const room = await createChatV2Room(
          validated.name,
          passwordHash,
          validated.durationMinutes,
          instanceId,
        );
        if (!room) {
          ack({
            success: false,
            code: "ROOM_LIMIT_REACHED",
            message: `作成できるルームは全体で最大${MAX_CHAT_V2_ROOMS}件です。`,
          });
          return;
        }
        io.emit("chat-v2:rooms-updated");
        ack({success: true, item: room});
      } catch (error) {
        logDatabaseError("チャットV2ルームの作成に失敗しました", error);
        ack({
          success: false,
          code: "ROOM_CREATE_FAILED",
          message: "ルームを作成できませんでした。",
        });
      }
    });

    socket.on("chat-v2:room:join", async (payload, ack) => {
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
      if (
        !isRecord(payload) ||
        !isPositiveId(payload.roomId) ||
        joiningSockets.has(socket.id)
      ) {
        ack({
          success: false,
          code: "INVALID_INPUT",
          message: "参加情報が不正です。",
        });
        return;
      }
      if (activeSeats.has(socket.id)) {
        ack({
          success: false,
          code: "ALREADY_JOINED",
          message: "先に現在のルームから退出してください。",
        });
        return;
      }

      const username = normalizeText(
        payload.username,
        1,
        MAX_USERNAME_LENGTH,
      );
      const password = payload.password;
      const requestedSeatToken =
        typeof payload.seatToken === "string" &&
        /^[A-Za-z0-9_-]{40,60}$/.test(payload.seatToken)
          ? payload.seatToken
          : null;
      if (!username) {
        ack({
          success: false,
          code: "INVALID_INPUT",
          message: "名前は1〜30文字で入力してください。",
        });
        return;
      }
      if (!requestedSeatToken && typeof password !== "string") {
        ack({
          success: false,
          code: "PASSWORD_REQUIRED",
          message: "ルームのパスワードを入力してください。",
        });
        return;
      }

      joiningSockets.add(socket.id);
      let claimedSeat: ActiveSeat | null = null;
      try {
        const room = await findChatV2Room(payload.roomId);
        if (!room) {
          ack({
            success: false,
            code: "ROOM_EXPIRED",
            message: "ルームが存在しないか、有効期限が切れています。",
          });
          return;
        }

        if (!requestedSeatToken) {
          const passwordValid = await verifyPassword(
            password as string,
            room.passwordHash,
          );
          if (!passwordValid) {
            ack({
              success: false,
              code: "INVALID_PASSWORD",
              message: "パスワードが違います。",
            });
            return;
          }
        }

        const reservation = await claimChatV2Seat(
          room.id,
          requestedSeatToken,
          instanceId,
          socket.id,
          instanceId,
        );
        if (reservation.status === "expired") {
          ack({
            success: false,
            code: "ROOM_EXPIRED",
            message: "ルームが存在しないか、有効期限が切れています。",
          });
          return;
        }
        if (reservation.status === "full") {
          ack({
            success: false,
            code: "ROOM_FULL",
            message: `このルームは満席です（最大${MAX_CHAT_V2_SEATS}席）。`,
          });
          return;
        }
        if (reservation.status === "invalid-seat") {
          ack({
            success: false,
            code: "SEAT_EXPIRED",
            message: "再接続用の席が期限切れです。パスワードを入力して再参加してください。",
          });
          return;
        }
        if (reservation.status !== "joined") {
          throw new Error("Unexpected chat room seat status");
        }
        claimedSeat = {
          roomId: room.id,
          seatToken: reservation.seatToken,
        };
        if (!socket.connected) {
          await leaveChatV2Seat(
            room.id,
            reservation.seatToken,
            instanceId,
            socket.id,
            instanceId,
          );
          claimedSeat = null;
          return;
        }

        activeSeats.set(socket.id, claimedSeat);
        await socket.join(socketRoom(room.id));
        const items = await findRecentChatV2Messages(room.id);
        const connected = await getChatV2RoomPresence(room.id);
        const latestRoom = await findChatV2Room(room.id);
        if (!latestRoom || !socket.connected) {
          activeSeats.delete(socket.id);
          socket.leave(socketRoom(room.id));
          await leaveChatV2Seat(
            room.id,
            reservation.seatToken,
            instanceId,
            socket.id,
            instanceId,
          );
          claimedSeat = null;
          ack({
            success: false,
            code: "ROOM_EXPIRED",
            message: "ルームの有効期限が切れました。",
          });
          return;
        }
        io.to(socketRoom(room.id)).emit("chat-v2:presence", {
          connected,
          maximum: MAX_CHAT_V2_SEATS,
        });
        io.emit("chat-v2:rooms-updated");
        ack({
          success: true,
          room: {
            id: latestRoom.id,
            name: latestRoom.name,
            expiresAt: latestRoom.expiresAt,
            createdAt: latestRoom.createdAt,
            connected,
          },
          seatToken: reservation.seatToken,
          items,
          presence: {connected, maximum: MAX_CHAT_V2_SEATS},
        });
      } catch (error) {
        logDatabaseError("チャットV2ルームへの参加に失敗しました", error);
        if (claimedSeat) {
          activeSeats.delete(socket.id);
          socket.leave(socketRoom(claimedSeat.roomId));
          try {
            await leaveChatV2Seat(
              claimedSeat.roomId,
              claimedSeat.seatToken,
              instanceId,
              socket.id,
              instanceId,
            );
          } catch (releaseError) {
            logDatabaseError(
              "参加失敗後のチャットV2席解放に失敗しました",
              releaseError,
            );
          }
        }
        ack({
          success: false,
          code: "ROOM_JOIN_FAILED",
          message: "ルームに参加できませんでした。時間をおいて再度お試しください。",
        });
      } finally {
        joiningSockets.delete(socket.id);
      }
    });

    socket.on("chat-v2:room:leave", async (payload, ack) => {
      if (typeof ack !== "function") {
        return;
      }
      const active = activeSeats.get(socket.id);
      if (
        !active ||
        !isRecord(payload) ||
        payload.roomId !== active.roomId ||
        payload.seatToken !== active.seatToken
      ) {
        ack({
          success: false,
          code: "NOT_JOINED",
          message: "退出するルームに参加していません。",
        });
        return;
      }

      try {
        await leaveChatV2Seat(
          active.roomId,
          active.seatToken,
          instanceId,
          socket.id,
          instanceId,
        );
        activeSeats.delete(socket.id);
        socket.leave(socketRoom(active.roomId));
        io.to(socketRoom(active.roomId)).emit("chat-v2:presence", {
          connected: await getChatV2RoomPresence(active.roomId),
          maximum: MAX_CHAT_V2_SEATS,
        });
        io.emit("chat-v2:rooms-updated");
        ack({success: true});
      } catch (error) {
        logDatabaseError("チャットV2ルームからの退出に失敗しました", error);
        ack({
          success: false,
          code: "ROOM_LEAVE_FAILED",
          message: "退出処理に失敗しました。",
        });
      }
    });

    socket.on("chat-v2:message:send", async (payload, ack) => {
      if (typeof ack !== "function") {
        return;
      }
      const active = activeSeats.get(socket.id);
      if (!active) {
        ack({
          success: false,
          code: "NOT_JOINED",
          message: "ルームに参加してから投稿してください。",
        });
        return;
      }
      if (
        !isRecord(payload) ||
        payload.roomId !== active.roomId ||
        payload.seatToken !== active.seatToken
      ) {
        ack({
          success: false,
          code: "INVALID_INPUT",
          message: "投稿先のルーム情報が不正です。",
        });
        return;
      }

      const validated = validateMessage(payload);
      if (!validated.success) {
        ack({success: false, code: "INVALID_INPUT", message: validated.message});
        return;
      }

      try {
        const item = await insertChatV2Message(
          active.roomId,
          active.seatToken,
          instanceId,
          socket.id,
          validated.username,
          validated.message,
          instanceId,
        );
        if (!item) {
          activeSeats.delete(socket.id);
          socket.leave(socketRoom(active.roomId));
          socket.emit("chat-v2:membership-lost", {
            message: "ルームの期限または参加席が終了しました。",
          });
          ack({
            success: false,
            code: "MEMBERSHIP_EXPIRED",
            message: "ルームの期限または参加席が終了しました。",
          });
          return;
        }
        io.to(socketRoom(active.roomId)).emit("chat-v2:message", item);
        ack({success: true, item});
      } catch (error) {
        logDatabaseError("チャットV2投稿の保存に失敗しました", error);
        ack({
          success: false,
          code: "SAVE_FAILED",
          message: "投稿を保存できませんでした。接続状態を確認してください。",
        });
      }
    });

    socket.on("disconnect", () => {
      activeSeats.delete(socket.id);
    });
  });
};
