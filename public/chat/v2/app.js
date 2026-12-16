(() => {
  "use strict";

  const MAX_USERNAME_LENGTH = 30;
  const MAX_MESSAGE_LENGTH = 1000;
  const MAX_VISIBLE_MESSAGES = 20;
  const SESSION_STORAGE_KEY = "chat-v2-active-seat";

  const socket = io();
  const createForm = document.getElementById("create-room-form");
  const roomNameInput = document.getElementById("room-name");
  const roomPasswordInput = document.getElementById("room-password");
  const roomDurationInput = document.getElementById("room-duration");
  const createButton = document.getElementById("create-room-button");
  const createError = document.getElementById("create-error");
  const roomList = document.getElementById("room-list");
  const roomsLoading = document.getElementById("rooms-loading");
  const roomsEmpty = document.getElementById("rooms-empty");
  const roomsError = document.getElementById("rooms-error");
  const usernameInput = document.getElementById("username-input");
  const connectionStatus = document.getElementById("connection-status");
  const pageError = document.getElementById("page-error");
  const chatPanel = document.getElementById("chat-panel");
  const activeRoomName = document.getElementById("active-room-name");
  const activeRoomMeta = document.getElementById("active-room-meta");
  const roomPresence = document.getElementById("room-presence");
  const leaveButton = document.getElementById("leave-room-button");
  const historyEmpty = document.getElementById("history-empty");
  const messageList = document.getElementById("message-list");
  const messageForm = document.getElementById("message-form");
  const messageInput = document.getElementById("message-input");
  const sendButton = document.getElementById("send-button");
  const activeUsername = document.getElementById("active-username");

  let activeRoom = null;
  let seatToken = null;
  let username = "";
  let joined = false;
  let joining = false;
  let sending = false;
  let joinAttempt = 0;
  let sendAttempt = 0;
  let restoreAttempted = false;
  let displayedMessages = new Map();
  let roomsRefreshTimer = 0;

  const showError = (element, message) => {
    element.textContent = message;
    element.hidden = false;
  };

  const clearError = (element) => {
    element.textContent = "";
    element.hidden = true;
  };

  const setFormDisabled = (disabled) => {
    messageInput.disabled = disabled;
    sendButton.disabled = disabled;
  };

  const parseMessage = (item) => {
    if (
      !item ||
      typeof item !== "object" ||
      !/^[1-9]\d*$/.test(String(item.id)) ||
      typeof item.roomId !== "string" ||
      typeof item.username !== "string" ||
      typeof item.message !== "string" ||
      typeof item.createdAt !== "string"
    ) {
      throw new Error("メッセージデータの形式が不正です");
    }
    return {...item, id: String(item.id)};
  };

  const compareMessages = (a, b) => {
    const timeOrder = a.createdAt.localeCompare(b.createdAt);
    if (timeOrder !== 0) {
      return timeOrder;
    }
    const aId = BigInt(a.id);
    const bId = BigInt(b.id);
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  };

  const createMessageElement = (message) => {
    const item = document.createElement("li");
    item.className = "message";
    const meta = document.createElement("div");
    meta.className = "message-meta";
    const name = document.createElement("span");
    name.className = "message-username";
    name.textContent = message.username;
    const time = document.createElement("time");
    time.dateTime = message.createdAt;
    const date = new Date(message.createdAt);
    time.textContent = Number.isNaN(date.getTime())
      ? "日時不明"
      : date.toLocaleString("ja-JP");
    meta.append(name, time);

    const text = document.createElement("p");
    text.className = "message-text";
    text.textContent = message.message;
    item.append(meta, text);
    return item;
  };

  const renderMessages = () => {
    const recent = [...displayedMessages.values()]
      .sort(compareMessages)
      .slice(-MAX_VISIBLE_MESSAGES);
    displayedMessages = new Map(recent.map((item) => [item.id, item]));
    messageList.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const message of recent) {
      fragment.appendChild(createMessageElement(message));
    }
    messageList.appendChild(fragment);
    historyEmpty.hidden = recent.length > 0;
    messageList.scrollTop = messageList.scrollHeight;
  };

  const mergeMessages = (items) => {
    for (const item of items) {
      const message = parseMessage(item);
      if (activeRoom && message.roomId === activeRoom.id) {
        displayedMessages.set(message.id, message);
      }
    }
    renderMessages();
  };

  const request = (eventName, payload) =>
    new Promise((resolve, reject) => {
      const callback = (timeoutError, response) => {
        if (timeoutError) {
          reject(new Error("サーバーから応答がありません。接続を確認してください。"));
          return;
        }
        resolve(response);
      };
      if (payload === undefined) {
        socket.timeout(10_000).emit(eventName, callback);
      } else {
        socket.timeout(10_000).emit(eventName, payload, callback);
      }
    });

  const loadRooms = async () => {
    if (!socket.connected) {
      return;
    }
    roomsLoading.hidden = false;
    roomsError.hidden = true;
    try {
      const response = await request("chat-v2:rooms:list");
      if (!response || response.success !== true || !Array.isArray(response.items)) {
        throw new Error(
          response && typeof response.message === "string"
            ? response.message
            : "ルーム一覧を取得できませんでした。",
        );
      }
      renderRooms(response.items);
    } catch (error) {
      showError(
        roomsError,
        error instanceof Error ? error.message : "ルーム一覧を取得できませんでした。",
      );
    } finally {
      roomsLoading.hidden = true;
    }
  };

  const renderRooms = (rooms) => {
    roomList.replaceChildren();
    for (const room of rooms) {
      const card = document.createElement("article");
      card.className = "room-card";

      const detail = document.createElement("div");
      const title = document.createElement("h3");
      title.textContent = room.name;
      const meta = document.createElement("p");
      meta.className = "room-meta";
      const expiresAt = new Date(room.expiresAt);
      const expiryText = Number.isNaN(expiresAt.getTime())
        ? "期限不明"
        : expiresAt.toLocaleTimeString("ja-JP");
      meta.textContent = `使用席 ${room.connected}/5 ・ 期限 ${expiryText}`;
      detail.append(title, meta);

      const passwordField = document.createElement("div");
      passwordField.className = "field";
      const label = document.createElement("label");
      const passwordInput = document.createElement("input");
      const inputId = `room-password-${room.id}`;
      label.htmlFor = inputId;
      label.textContent = "ルームのパスワード";
      passwordInput.id = inputId;
      passwordInput.type = "password";
      passwordInput.autocomplete = "current-password";
      passwordInput.maxLength = 128;
      passwordField.append(label, passwordInput);

      const joinButton = document.createElement("button");
      joinButton.type = "button";
      joinButton.textContent = "参加";
      joinButton.disabled = !socket.connected || joining || Boolean(activeRoom);
      joinButton.addEventListener("click", () => {
        void joinRoom(room, passwordInput.value);
      });

      card.append(detail, passwordField, joinButton);
      roomList.appendChild(card);
    }
    roomsEmpty.hidden = rooms.length > 0;
  };

  const readStoredSeat = () => {
    try {
      const value = JSON.parse(sessionStorage.getItem(SESSION_STORAGE_KEY) || "null");
      if (
        value &&
        typeof value === "object" &&
        typeof value.roomId === "string" &&
        /^[1-9]\d*$/.test(value.roomId) &&
        typeof value.seatToken === "string" &&
        typeof value.username === "string"
      ) {
        return value;
      }
    } catch (_error) {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    }
    return null;
  };

  const storeSeat = () => {
    if (activeRoom && seatToken) {
      sessionStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify({
          roomId: activeRoom.id,
          seatToken,
          username,
        }),
      );
    }
  };

  const resetActiveRoom = (message) => {
    activeRoom = null;
    seatToken = null;
    username = "";
    joined = false;
    joining = false;
    sending = false;
    displayedMessages.clear();
    chatPanel.hidden = true;
    setFormDisabled(true);
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    if (message) {
      showError(pageError, message);
    }
    void loadRooms();
  };

  const joinRoom = async (room, suppliedPassword, resumeToken = null, resumeUsername = "") => {
    if (joining || activeRoom) {
      return;
    }
    const normalizedUsername = Array.from(
      (resumeUsername || usernameInput.value).trim(),
    ).join("");
    const usernameLength = Array.from(normalizedUsername).length;
    if (usernameLength < 1 || usernameLength > MAX_USERNAME_LENGTH) {
      showError(pageError, "ユーザー名は1〜30文字で入力してください。");
      return;
    }
    if (!resumeToken && (typeof suppliedPassword !== "string" || suppliedPassword.length === 0)) {
      showError(pageError, "ルームのパスワードを入力してください。");
      return;
    }
    if (!socket.connected) {
      showError(pageError, "サーバーに接続してから参加してください。");
      return;
    }

    joining = true;
    clearError(pageError);
    const attempt = ++joinAttempt;
    try {
      const response = await request("chat-v2:room:join", {
        roomId: room.id,
        username: normalizedUsername,
        password: resumeToken ? undefined : suppliedPassword,
        seatToken: resumeToken || undefined,
      });
      if (attempt !== joinAttempt) {
        return;
      }
      if (!response || response.success !== true) {
        if (response && response.code === "SEAT_EXPIRED") {
          sessionStorage.removeItem(SESSION_STORAGE_KEY);
          showError(pageError, response.message);
          return;
        }
        if (resumeToken) {
          sessionStorage.removeItem(SESSION_STORAGE_KEY);
        }
        throw new Error(
          response && typeof response.message === "string"
            ? response.message
            : "ルームに参加できませんでした。",
        );
      }

      activeRoom = response.room;
      seatToken = response.seatToken;
      username = normalizedUsername;
      joined = true;
      displayedMessages.clear();
      activeRoomName.textContent = activeRoom.name;
      activeRoomMeta.textContent = `有効期限: ${new Date(activeRoom.expiresAt).toLocaleString("ja-JP")}`;
      activeUsername.textContent = `参加者: ${username}`;
      roomPresence.textContent = `参加中 ${response.presence.connected}/${response.presence.maximum}`;
      usernameInput.value = username;
      chatPanel.hidden = false;
      setFormDisabled(false);
      mergeMessages(response.items);
      storeSeat();
      await loadRooms();
    } catch (error) {
      if (attempt === joinAttempt) {
        showError(
          pageError,
          error instanceof Error ? error.message : "ルームに参加できませんでした。",
        );
      }
    } finally {
      if (attempt === joinAttempt) {
        joining = false;
        void loadRooms();
      }
    }
  };

  const createRoom = async (event) => {
    event.preventDefault();
    if (!socket.connected) {
      showError(createError, "サーバーに接続してから作成してください。");
      return;
    }
    const name = roomNameInput.value.trim();
    const password = roomPasswordInput.value;
    const durationMinutes = Number(roomDurationInput.value);
    if (Array.from(name).length < 1 || Array.from(name).length > 50) {
      showError(createError, "ルーム名は1〜50文字で入力してください。");
      return;
    }
    if (password.length < 1 || Array.from(password).length > 128) {
      showError(createError, "パスワードは1〜128文字で入力してください。");
      return;
    }
    if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 60) {
      showError(createError, "有効時間は1〜60分で指定してください。");
      return;
    }

    createButton.disabled = true;
    clearError(createError);
    try {
      const response = await request("chat-v2:room:create", {
        name,
        password,
        durationMinutes,
      });
      if (!response || response.success !== true) {
        throw new Error(
          response && typeof response.message === "string"
            ? response.message
            : "ルームを作成できませんでした。",
        );
      }
      roomNameInput.value = "";
      roomPasswordInput.value = "";
      await loadRooms();
    } catch (error) {
      showError(
        createError,
        error instanceof Error ? error.message : "ルームを作成できませんでした。",
      );
    } finally {
      createButton.disabled = !socket.connected;
    }
  };

  const leaveRoom = async () => {
    if (!activeRoom || !seatToken || !joined || !socket.connected) {
      showError(pageError, "接続中のルームから退出できません。");
      return;
    }
    leaveButton.disabled = true;
    try {
      const response = await request("chat-v2:room:leave", {
        roomId: activeRoom.id,
        seatToken,
      });
      if (!response || response.success !== true) {
        throw new Error(
          response && typeof response.message === "string"
            ? response.message
            : "退出できませんでした。",
        );
      }
      resetActiveRoom();
      clearError(pageError);
    } catch (error) {
      showError(
        pageError,
        error instanceof Error ? error.message : "退出できませんでした。",
      );
    } finally {
      leaveButton.disabled = false;
    }
  };

  const sendMessage = async (event) => {
    event.preventDefault();
    if (!activeRoom || !seatToken || !joined || sending) {
      return;
    }
    const message = messageInput.value.trim();
    const length = Array.from(message).length;
    if (length < 1 || length > MAX_MESSAGE_LENGTH) {
      showError(pageError, "コメントは1〜1,000文字で入力してください。");
      return;
    }

    sending = true;
    const attempt = ++sendAttempt;
    setFormDisabled(true);
    clearError(pageError);
    try {
      const response = await request("chat-v2:message:send", {
        roomId: activeRoom.id,
        seatToken,
        username,
        message,
      });
      if (attempt !== sendAttempt) {
        return;
      }
      if (!response || response.success !== true) {
        throw new Error(
          response && typeof response.message === "string"
            ? response.message
            : "投稿できませんでした。",
        );
      }
      messageInput.value = "";
    } catch (error) {
      if (attempt === sendAttempt) {
        showError(
          pageError,
          error instanceof Error ? error.message : "投稿できませんでした。",
        );
      }
    } finally {
      if (attempt === sendAttempt) {
        sending = false;
        setFormDisabled(!joined);
      }
    }
  };

  socket.on("connect", () => {
    connectionStatus.textContent = "サーバーに接続しました。";
    void loadRooms();
    if (activeRoom && seatToken) {
      const room = activeRoom;
      const token = seatToken;
      const currentUsername = username;
      activeRoom = null;
      joined = false;
      void joinRoom(room, "", token, currentUsername);
      return;
    }
    if (!restoreAttempted) {
      restoreAttempted = true;
      const stored = readStoredSeat();
      if (stored) {
        usernameInput.value = stored.username;
        void joinRoom(
          {id: stored.roomId, name: "再接続中のルーム"},
          "",
          stored.seatToken,
          stored.username,
        );
      }
    }
  });

  socket.on("disconnect", () => {
    joinAttempt += 1;
    sendAttempt += 1;
    joining = false;
    joined = false;
    sending = false;
    chatPanel.hidden = true;
    setFormDisabled(true);
    connectionStatus.textContent = "切断されました。再接続しています...";
  });

  socket.on("connect_error", () => {
    connectionStatus.textContent = "サーバーに接続できません。再接続しています...";
  });

  socket.on("chat-v2:rooms-updated", () => {
    if (roomsRefreshTimer) {
      window.clearTimeout(roomsRefreshTimer);
    }
    roomsRefreshTimer = window.setTimeout(() => {
      roomsRefreshTimer = 0;
      void loadRooms();
    }, 100);
  });

  socket.on("chat-v2:presence", (value) => {
    if (
      value &&
      Number.isInteger(value.connected) &&
      Number.isInteger(value.maximum)
    ) {
      roomPresence.textContent = `参加中 ${value.connected}/${value.maximum}`;
    }
  });

  socket.on("chat-v2:message", (item) => {
    if (!joined || !activeRoom) {
      return;
    }
    try {
      mergeMessages([item]);
    } catch (error) {
      showError(
        pageError,
        error instanceof Error ? error.message : "新着メッセージを表示できませんでした。",
      );
    }
  });

  socket.on("chat-v2:membership-lost", (value) => {
    joinAttempt += 1;
    sendAttempt += 1;
    const message =
      value && typeof value.message === "string"
        ? value.message
        : "ルームの参加席が終了しました。";
    resetActiveRoom(message);
  });

  createForm.addEventListener("submit", createRoom);
  leaveButton.addEventListener("click", () => {
    void leaveRoom();
  });
  messageForm.addEventListener("submit", sendMessage);

  usernameInput.addEventListener("change", () => {
    if (joined) {
      usernameInput.value = username;
    }
  });
  void loadRooms();
})();
