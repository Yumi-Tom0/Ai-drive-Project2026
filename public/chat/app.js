(() => {
  "use strict";

  const MAX_USERNAME_LENGTH = 30;
  const MAX_MESSAGE_LENGTH = 1000;
  const MAX_VISIBLE_MESSAGES = 20;

  const socket = io();
  const joinForm = document.getElementById("join-form");
  const usernameInput = document.getElementById("username-input");
  const joinButton = document.getElementById("join-button");
  const joinSection = document.getElementById("join-section");
  const chatSection = document.getElementById("chat-section");
  const messageForm = document.getElementById("message-form");
  const messageInput = document.getElementById("message-input");
  const sendButton = document.getElementById("send-button");
  const activeUsername = document.getElementById("active-username");
  const messageList = document.getElementById("message-list");
  const historyLoading = document.getElementById("history-loading");
  const historyEmpty = document.getElementById("history-empty");
  const connectionStatus = document.getElementById("connection-status");
  const presence = document.getElementById("presence");
  const errorArea = document.getElementById("chat-error");

  let username = "";
  let joinRequested = false;
  let joining = false;
  let joined = false;
  let sending = false;
  let joinAttempt = 0;
  let sendAttempt = 0;
  let displayedMessages = new Map();
  let messagesDuringJoin = new Map();

  const showError = (message) => {
    errorArea.textContent = message;
    errorArea.hidden = false;
  };

  const clearError = () => {
    errorArea.textContent = "";
    errorArea.hidden = true;
  };

  const setSendDisabled = (disabled) => {
    messageInput.disabled = disabled;
    sendButton.disabled = disabled;
  };

  const parseMessage = (item) => {
    if (
      !item ||
      typeof item !== "object" ||
      !/^[1-9]\d*$/.test(String(item.id)) ||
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
      displayedMessages.set(message.id, message);
    }
    renderMessages();
  };

  const handleJoinFailure = (message) => {
    joining = false;
    joined = false;
    joinRequested = false;
    joinSection.hidden = false;
    chatSection.hidden = true;
    joinButton.disabled = !socket.connected;
    historyLoading.hidden = true;
    setSendDisabled(true);
    showError(message);
  };

  const joinChat = () => {
    if (!socket.connected || joining) {
      return;
    }

    joining = true;
    joined = false;
    messagesDuringJoin = new Map();
    const attempt = ++joinAttempt;
    joinButton.disabled = true;
    historyLoading.hidden = false;
    chatSection.hidden = false;
    connectionStatus.textContent = "チャットに参加しています...";

    socket.timeout(10_000).emit("chat:join", (timeoutError, response) => {
      if (attempt !== joinAttempt) {
        return;
      }
      historyLoading.hidden = true;
      if (timeoutError) {
        handleJoinFailure("参加結果を確認できませんでした。接続を確認して再度お試しください。");
        return;
      }
      if (!response || response.success !== true || !Array.isArray(response.items)) {
        handleJoinFailure(
          response && typeof response.message === "string"
            ? response.message
            : "チャットに参加できませんでした。",
        );
        return;
      }

      try {
        displayedMessages = new Map();
        mergeMessages(response.items);
        mergeMessages([...messagesDuringJoin.values()]);
      } catch (error) {
        handleJoinFailure(
          error instanceof Error ? error.message : "履歴を表示できませんでした。",
        );
        return;
      }

      messagesDuringJoin.clear();
      joining = false;
      joined = true;
      joinRequested = true;
      joinSection.hidden = true;
      chatSection.hidden = false;
      setSendDisabled(!joined || sending);
      connectionStatus.textContent = "チャットに参加中です。";
      if (
        response.presence &&
        Number.isInteger(response.presence.connected) &&
        Number.isInteger(response.presence.maximum)
      ) {
        presence.textContent = `参加中 ${response.presence.connected}/${response.presence.maximum}`;
      }
      clearError();
    });
  };

  socket.on("connect", () => {
    connectionStatus.textContent = "サーバーに接続しました。";
    joinButton.disabled = false;
    if (joinRequested) {
      joinChat();
    }
  });

  socket.on("disconnect", () => {
    joinAttempt += 1;
    sendAttempt += 1;
    if (sending) {
      showError(
        "切断前の送信結果を確認できませんでした。再接続後に履歴を確認してください。",
      );
    }
    sending = false;
    joined = false;
    joining = false;
    messagesDuringJoin.clear();
    setSendDisabled(true);
    chatSection.hidden = true;
    joinSection.hidden = false;
    connectionStatus.textContent = "切断されました。再接続しています...";
  });

  socket.on("connect_error", () => {
    connectionStatus.textContent = "サーバーに接続できません。再接続しています...";
    joinButton.disabled = true;
  });

  socket.on("chat:presence", (value) => {
    if (
      value &&
      Number.isInteger(value.connected) &&
      Number.isInteger(value.maximum)
    ) {
      presence.textContent = `参加中 ${value.connected}/${value.maximum}`;
    }
  });

  socket.on("chat:membership-lost", (value) => {
    joinAttempt += 1;
    sendAttempt += 1;
    joining = false;
    joined = false;
    joinRequested = false;
    messagesDuringJoin.clear();
    joinSection.hidden = false;
    chatSection.hidden = true;
    joinButton.disabled = !socket.connected;
    setSendDisabled(true);
    connectionStatus.textContent = "チャットから切断されました。再参加してください。";
    showError(
      value && typeof value.message === "string"
        ? value.message
        : "チャットの参加枠を確認できませんでした。もう一度参加してください。",
    );
  });

  socket.on("chat:message", (item) => {
    try {
      const message = parseMessage(item);
      if (joining) {
        messagesDuringJoin.set(message.id, message);
      } else if (joined) {
        mergeMessages([message]);
      }
    } catch (error) {
      showError(
        error instanceof Error ? error.message : "新着メッセージを表示できませんでした。",
      );
    }
  });

  joinForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const normalizedUsername = usernameInput.value.trim();
    const length = Array.from(normalizedUsername).length;
    if (length < 1 || length > MAX_USERNAME_LENGTH) {
      showError("ユーザー名は1〜30文字で入力してください。");
      return;
    }
    if (!socket.connected) {
      showError("サーバーに接続してから参加してください。");
      return;
    }

    username = normalizedUsername;
    activeUsername.textContent = username;
    joinRequested = true;
    clearError();
    joinChat();
  });

  messageForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!joined || sending) {
      return;
    }

    const message = messageInput.value.trim();
    const length = Array.from(message).length;
    if (length < 1 || length > MAX_MESSAGE_LENGTH) {
      showError("コメントは1〜1,000文字で入力してください。");
      return;
    }

    sending = true;
    const attempt = ++sendAttempt;
    messageInput.disabled = true;
    sendButton.disabled = true;
    clearError();
    socket.timeout(10_000).emit(
      "chat:send",
      {username, message},
      (timeoutError, response) => {
        if (attempt !== sendAttempt) {
          return;
        }
        sending = false;
        setSendDisabled(!joined);
        if (timeoutError) {
          showError(
            "送信結果を確認できませんでした。再接続後に履歴を確認してください。内容は入力欄に残しています。",
          );
          return;
        }
        if (!response || response.success !== true) {
          showError(
            response && typeof response.message === "string"
              ? response.message
              : "投稿できませんでした。",
          );
          return;
        }
        messageInput.value = "";
        clearError();
      },
    );
  });
})();
