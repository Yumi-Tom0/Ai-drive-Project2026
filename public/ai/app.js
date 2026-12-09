(() => {
  "use strict";

  const MAX_HISTORY_ITEMS = 20;
  const MAX_PROMPT_LENGTH = 2000;
  const REQUEST_TIMEOUT_MS = 45_000;

  const askForm = document.getElementById("ai-ask-form");
  const promptInput = document.getElementById("prompt-input");
  const submitButton = document.getElementById("submit-button");
  const askError = document.getElementById("ask-error");
  const askLoading = document.getElementById("ask-loading");
  const answerSection = document.getElementById("answer-section");
  const answerText = document.getElementById("answer-text");

  const historyLoading = document.getElementById("history-loading");
  const historyError = document.getElementById("history-error");
  const historyEmpty = document.getElementById("history-empty");
  const historyList = document.getElementById("history-list");
  const historyCount = document.getElementById("history-count");

  /**
   * 質問入力欄と送信ボタンの有効/無効を切り替える
   */
  const setFormDisabled = (disabled) => {
    if (promptInput) {
      promptInput.disabled = disabled;
    }
    if (submitButton) {
      submitButton.disabled = disabled;
    }
  };

  const showAskError = (message) => {
    if (askError) {
      askError.textContent = message;
      askError.hidden = false;
    }
  };

  const hideAskError = () => {
    if (askError) {
      askError.textContent = "";
      askError.hidden = true;
    }
  };

  /**
   * 履歴エリアの各状態表示（読み込み中・エラー・0件・一覧）を初期化する
   */
  const resetHistoryView = () => {
    if (historyLoading) {
      historyLoading.hidden = true;
    }
    if (historyError) {
      historyError.hidden = true;
      historyError.textContent = "";
    }
    if (historyEmpty) {
      historyEmpty.hidden = true;
    }
    if (historyList) {
      historyList.hidden = true;
      historyList.replaceChildren();
    }
    if (historyCount) {
      historyCount.hidden = true;
      historyCount.textContent = "";
    }
  };

  /**
   * ISO日時文字列を表示用の文字列へ安全に整形する
   */
  const formatCreatedAt = (isoString) => {
    if (typeof isoString !== "string" || !isoString) {
      return "日時不明";
    }
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) {
      return isoString;
    }
    return date.toLocaleString("ja-JP", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  };

  /**
   * 履歴1件分のDOM要素を生成する（XSS防止のため必ず textContent を使用する）
   */
  const createHistoryItemElement = (item) => {
    const article = document.createElement("article");
    article.className = "history-item";

    const metaDiv = document.createElement("div");
    metaDiv.className = "history-meta";

    const timeEl = document.createElement("time");
    if (typeof item.createdAt === "string") {
      timeEl.dateTime = item.createdAt;
    }
    timeEl.textContent = formatCreatedAt(item.createdAt);
    metaDiv.appendChild(timeEl);

    const questionBlock = document.createElement("div");
    questionBlock.className = "history-block history-question";
    const qLabel = document.createElement("span");
    qLabel.className = "history-label";
    qLabel.textContent = "質問";
    const qText = document.createElement("p");
    qText.className = "history-text";
    qText.textContent = item.prompt;
    questionBlock.append(qLabel, qText);

    const answerBlock = document.createElement("div");
    answerBlock.className = "history-block history-answer";
    const aLabel = document.createElement("span");
    aLabel.className = "history-label";
    aLabel.textContent = "回答";
    const aText = document.createElement("p");
    aText.className = "history-text";
    aText.textContent = item.response;
    answerBlock.append(aLabel, aText);

    article.append(metaDiv, questionBlock, answerBlock);
    return article;
  };

  /**
   * GET /api/ai/history の JSON 構造を検証し、安全な配列を返す
   */
  const parseAndValidateHistoryPayload = (payload) => {
    if (typeof payload !== "object" || payload === null) {
      throw new Error("履歴データの形式が不正です");
    }
    if (payload.success !== true || !Array.isArray(payload.items)) {
      throw new Error("履歴データの構造が不正です");
    }

    const validated = payload.items.map((item) => {
      if (
        typeof item !== "object" ||
        item === null ||
        typeof item.prompt !== "string" ||
        typeof item.response !== "string"
      ) {
        throw new Error("履歴項目の形式が不正です");
      }
      return item;
    });

    // サーバー側から新しい順（created_at DESC, id DESC）で返却されるため、先頭から最大20件を採用
    return validated.slice(0, MAX_HISTORY_ITEMS);
  };

  const fetchHistory = async () => {
    const response = await fetch("/api/ai/history", {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
    });

    let payload;
    try {
      payload = await response.json();
    } catch (_jsonError) {
      if (!response.ok) {
        throw new Error(`履歴の取得に失敗しました（HTTP ${response.status}）`);
      }
      throw new Error("サーバーから不正な形式のデータが返されました");
    }

    if (!response.ok) {
      const message =
        payload &&
        typeof payload === "object" &&
        typeof payload.message === "string"
          ? payload.message
          : `履歴の取得に失敗しました（HTTP ${response.status}）`;
      throw new Error(message);
    }

    return parseAndValidateHistoryPayload(payload);
  };

  const renderHistory = (items) => {
    resetHistoryView();

    if (items.length === 0) {
      if (historyEmpty) {
        historyEmpty.hidden = false;
      }
      return;
    }

    if (historyCount) {
      historyCount.textContent = `${items.length}件`;
      historyCount.hidden = false;
    }

    if (historyList) {
      const fragment = document.createDocumentFragment();
      for (const item of items) {
        fragment.appendChild(createHistoryItemElement(item));
      }
      historyList.appendChild(fragment);
      historyList.hidden = false;
    }
  };

  const showHistoryError = (error) => {
    if (!historyError) {
      return;
    }

    const message =
      error instanceof Error && error.message
        ? error.message
        : "履歴の取得に失敗しました。再読み込みしてください。";
    historyError.textContent = `履歴の取得に失敗しました: ${message}`;
    historyError.hidden = false;
  };

  /**
   * 初期履歴の取得と描画
   */
  const loadInitialHistory = async () => {
    // 初期取得中は質問欄と送信ボタンを止める
    setFormDisabled(true);
    resetHistoryView();
    if (historyLoading) {
      historyLoading.hidden = false;
    }

    try {
      renderHistory(await fetchHistory());
    } catch (error) {
      // 取得失敗は0件表示と区別し、エラー領域に表示する
      resetHistoryView();
      showHistoryError(error);
    } finally {
      // 失敗した場合でも必ず質問欄と送信ボタンを操作可能へ戻す
      setFormDisabled(false);
    }
  };

  const refreshHistory = async () => {
    try {
      renderHistory(await fetchHistory());
    } catch (error) {
      showHistoryError(error);
    }
  };

  const submitQuestion = async () => {
    const prompt = promptInput ? promptInput.value.trim() : "";
    const promptLength = Array.from(prompt).length;

    if (promptLength < 1 || promptLength > MAX_PROMPT_LENGTH) {
      showAskError("1文字以上2,000文字以内で入力してください。");
      return;
    }

    hideAskError();
    if (answerSection) {
      answerSection.hidden = true;
    }
    if (answerText) {
      answerText.textContent = "";
    }
    if (askLoading) {
      askLoading.hidden = false;
    }
    setFormDisabled(true);

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch("/api/ai/ask", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({prompt}),
        signal: controller.signal,
      });

      let payload;
      try {
        payload = await response.json();
      } catch (_jsonError) {
        if (!response.ok) {
          throw new Error(`質問の送信に失敗しました（HTTP ${response.status}）`);
        }
        throw new Error("サーバーから不正な形式のデータが返されました");
      }

      if (!response.ok) {
        const error = new Error(
          payload &&
            typeof payload === "object" &&
            typeof payload.message === "string"
            ? payload.message
            : `質問の送信に失敗しました（HTTP ${response.status}）`,
        );
        error.status = response.status;
        error.code =
          payload && typeof payload === "object" ? payload.code : undefined;
        throw error;
      }

      const item =
        payload && typeof payload === "object" ? payload.item : null;
      if (
        !payload ||
        typeof payload !== "object" ||
        payload.success !== true ||
        typeof item !== "object" ||
        item === null ||
        typeof item.prompt !== "string" ||
        typeof item.response !== "string"
      ) {
        throw new Error("サーバーから不正な回答データが返されました");
      }

      if (answerText) {
        answerText.textContent = item.response;
      }
      if (answerSection) {
        answerSection.hidden = false;
      }
      if (promptInput) {
        promptInput.value = "";
      }

      window.clearTimeout(timeoutId);
      await refreshHistory();
    } catch (error) {
      if (timedOut || (error instanceof Error && error.name === "AbortError")) {
        showAskError("応答がタイムアウトしました。時間をおいて再度お試しください。");
      } else if (error && (error.status === 504 || error.code === "AI_TIMEOUT")) {
        showAskError("応答がタイムアウトしました。時間をおいて再度お試しください。");
      } else if (error instanceof TypeError) {
        showAskError(
          "AIサービスと通信できませんでした。時間をおいて再度お試しください。",
        );
      } else {
        showAskError(
          error instanceof Error && error.message
            ? error.message
            : "質問の送信に失敗しました。時間をおいて再度お試しください。",
        );
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (askLoading) {
        askLoading.hidden = true;
      }
      setFormDisabled(false);
    }
  };

  if (askForm) {
    askForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      await submitQuestion();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", loadInitialHistory);
  } else {
    loadInitialHistory();
  }
})();
