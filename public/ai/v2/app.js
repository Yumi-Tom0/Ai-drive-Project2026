(() => {
  "use strict";

  const MAX_TITLE_LENGTH = 50;
  const MAX_PROMPT_LENGTH = 2000;
  const MAX_DISPLAYED_TURNS = 20;
  const REQUEST_TIMEOUT_MS = 45_000;

  const createForm = document.getElementById("conversation-create-form");
  const titleInput = document.getElementById("conversation-title");
  const createButton = document.getElementById("conversation-create-button");
  const createError = document.getElementById("conversation-create-error");
  const conversationList = document.getElementById("conversation-list");
  const conversationEmpty = document.getElementById("conversation-empty");
  const conversationListError = document.getElementById("conversation-list-error");
  const selectedConversationTitle = document.getElementById(
    "selected-conversation-title",
  );
  const turnForm = document.getElementById("turn-form");
  const promptInput = document.getElementById("turn-prompt");
  const submitButton = document.getElementById("turn-submit-button");
  const turnSubmitting = document.getElementById("turn-submitting");
  const turnLoading = document.getElementById("turn-loading");
  const turnEmpty = document.getElementById("turn-empty");
  const turnList = document.getElementById("turn-list");
  const turnError = document.getElementById("turn-error");

  let selectedConversationId = null;
  let selectionRequestId = 0;
  let isCreatingConversation = false;
  let isSubmittingTurn = false;
  let currentTurns = [];
  let lastConversationItems = [];

  const showError = (element, message) => {
    if (element) {
      element.textContent = message;
      element.hidden = false;
    }
  };

  const clearError = (element) => {
    if (element) {
      element.textContent = "";
      element.hidden = true;
    }
  };

  const setTurnFormDisabled = (disabled) => {
    if (promptInput) {
      promptInput.disabled = disabled;
    }
    if (submitButton) {
      submitButton.disabled = disabled;
    }
  };

  const requestJson = async (url, options) => {
    const response = await fetch(url, options);
    let payload;
    try {
      payload = await response.json();
    } catch (_jsonError) {
      if (!response.ok) {
        throw new Error(`通信に失敗しました（HTTP ${response.status}）`);
      }
      throw new Error("サーバーから不正な形式のデータが返されました");
    }

    if (!response.ok) {
      const error = new Error(
        payload &&
          typeof payload === "object" &&
          typeof payload.message === "string"
          ? payload.message
          : `通信に失敗しました（HTTP ${response.status}）`,
      );
      error.status = response.status;
      error.code =
        payload && typeof payload === "object" ? payload.code : undefined;
      throw error;
    }
    return payload;
  };

  const parseConversations = (payload) => {
    if (
      !payload ||
      typeof payload !== "object" ||
      payload.success !== true ||
      !Array.isArray(payload.items)
    ) {
      throw new Error("会話一覧の形式が不正です");
    }
    return payload.items.map((item) => {
      if (
        !item ||
        typeof item !== "object" ||
        typeof item.id !== "string" ||
        !/^[1-9]\d*$/.test(item.id) ||
        typeof item.title !== "string"
      ) {
        throw new Error("会話データの形式が不正です");
      }
      return item;
    });
  };

  const parseTurns = (payload) => {
    if (
      !payload ||
      typeof payload !== "object" ||
      payload.success !== true ||
      !Array.isArray(payload.items)
    ) {
      throw new Error("会話履歴の形式が不正です");
    }
    return payload.items.map((item) => {
      if (
        !item ||
        typeof item !== "object" ||
        typeof item.prompt !== "string" ||
        typeof item.response !== "string"
      ) {
        throw new Error("会話履歴項目の形式が不正です");
      }
      return item;
    });
  };

  const renderConversations = (conversations) => {
    if (!conversationList) {
      return;
    }
    conversationList.replaceChildren();
    for (const conversation of conversations) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "conversation-choice";
      button.textContent = conversation.title;
      button.disabled = isSubmittingTurn || isCreatingConversation;
      if (conversation.id === selectedConversationId) {
        button.classList.add("selected");
        button.setAttribute("aria-current", "true");
      }
      button.addEventListener("click", () => {
        void selectConversation(conversation);
      });
      conversationList.appendChild(button);
    }
    if (conversationEmpty) {
      conversationEmpty.hidden = conversations.length > 0;
    }
  };

  const createTurnElement = (turn) => {
    const article = document.createElement("article");
    article.className = "turn-item";

    const questionLabel = document.createElement("p");
    questionLabel.className = "turn-label";
    questionLabel.textContent = "質問";
    const questionText = document.createElement("p");
    questionText.className = "turn-text";
    questionText.textContent = turn.prompt;

    const answerBlock = document.createElement("div");
    answerBlock.className = "turn-answer";
    const answerLabel = document.createElement("p");
    answerLabel.className = "turn-label";
    answerLabel.textContent = "回答";
    const answerText = document.createElement("p");
    answerText.className = "turn-text";
    answerText.textContent = turn.response;
    answerBlock.append(answerLabel, answerText);

    article.append(questionLabel, questionText, answerBlock);
    return article;
  };

  const renderTurns = (turns) => {
    currentTurns = turns.slice(-MAX_DISPLAYED_TURNS);
    if (turnList) {
      turnList.replaceChildren();
      const fragment = document.createDocumentFragment();
      for (const turn of currentTurns) {
        fragment.appendChild(createTurnElement(turn));
      }
      turnList.appendChild(fragment);
    }
    if (turnEmpty) {
      turnEmpty.hidden = currentTurns.length > 0;
    }
  };

  const selectConversation = async (conversation) => {
    selectedConversationId = conversation.id;
    const requestId = ++selectionRequestId;
    renderConversations(lastConversationItems);
    if (selectedConversationTitle) {
      selectedConversationTitle.textContent = conversation.title;
    }
    currentTurns = [];
    if (turnList) {
      turnList.replaceChildren();
    }
    if (turnEmpty) {
      turnEmpty.hidden = true;
    }
    clearError(turnError);
    if (turnLoading) {
      turnLoading.hidden = false;
    }
    setTurnFormDisabled(true);

    try {
      const payload = await requestJson(
        `/api/ai/v2/conversations/${encodeURIComponent(conversation.id)}/turns`,
        {headers: {Accept: "application/json"}},
      );
      if (requestId !== selectionRequestId) {
        return;
      }
      renderTurns(parseTurns(payload));
    } catch (error) {
      if (requestId === selectionRequestId) {
        showError(
          turnError,
          error instanceof Error ? error.message : "会話履歴を取得できませんでした",
        );
      }
    } finally {
      if (requestId === selectionRequestId) {
        if (turnLoading) {
          turnLoading.hidden = true;
        }
        setTurnFormDisabled(!selectedConversationId || isSubmittingTurn);
      }
    }
  };

  const loadConversations = async (preferredId = null) => {
    const payload = await requestJson("/api/ai/v2/conversations", {
      headers: {Accept: "application/json"},
    });
    lastConversationItems = parseConversations(payload);
    renderConversations(lastConversationItems);

    const selected =
      lastConversationItems.find((item) => item.id === preferredId) ||
      lastConversationItems.find(
        (item) => item.id === selectedConversationId,
      ) ||
      lastConversationItems[0];

    if (selected) {
      await selectConversation(selected);
      return;
    }

    selectedConversationId = null;
    selectionRequestId++;
    if (selectedConversationTitle) {
      selectedConversationTitle.textContent = "会話を選択してください";
    }
    if (turnList) {
      turnList.replaceChildren();
    }
    currentTurns = [];
    if (turnEmpty) {
      turnEmpty.hidden = true;
    }
    if (turnLoading) {
      turnLoading.hidden = true;
    }
    setTurnFormDisabled(true);
  };

  const createConversation = async () => {
    if (isCreatingConversation || isSubmittingTurn) {
      return;
    }

    const title = titleInput ? titleInput.value.trim() : "";
    const titleLength = Array.from(title).length;
    if (titleLength < 1 || titleLength > MAX_TITLE_LENGTH) {
      showError(createError, "会話名は1〜50文字で入力してください。");
      return;
    }

    clearError(createError);
    isCreatingConversation = true;
    if (createButton) {
      createButton.disabled = true;
    }
    setTurnFormDisabled(true);
    renderConversations(lastConversationItems);

    try {
      const payload = await requestJson("/api/ai/v2/conversations", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({title}),
      });
      if (
        !payload ||
        typeof payload !== "object" ||
        payload.success !== true ||
        !payload.item ||
        typeof payload.item.id !== "string" ||
        typeof payload.item.title !== "string"
      ) {
        throw new Error("サーバーから不正な会話データが返されました");
      }
      if (titleInput) {
        titleInput.value = "";
      }
      lastConversationItems = [payload.item, ...lastConversationItems];
      renderConversations(lastConversationItems);
      await selectConversation(payload.item);
    } catch (error) {
      showError(
        createError,
        error instanceof Error ? error.message : "会話を作成できませんでした",
      );
    } finally {
      isCreatingConversation = false;
      if (createButton) {
        createButton.disabled = isSubmittingTurn;
      }
      setTurnFormDisabled(!selectedConversationId || isSubmittingTurn);
      renderConversations(lastConversationItems);
    }
  };

  const submitTurn = async () => {
    if (isSubmittingTurn || isCreatingConversation) {
      return;
    }

    if (!selectedConversationId) {
      showError(turnError, "先に会話を選択してください。");
      return;
    }

    const prompt = promptInput ? promptInput.value.trim() : "";
    const promptLength = Array.from(prompt).length;
    if (promptLength < 1 || promptLength > MAX_PROMPT_LENGTH) {
      showError(turnError, "質問は1〜2,000文字で入力してください。");
      return;
    }

    const conversationId = selectedConversationId;
    clearError(turnError);
    isSubmittingTurn = true;
    if (turnSubmitting) {
      turnSubmitting.hidden = false;
    }
    if (submitButton) {
      submitButton.disabled = true;
    }
    if (promptInput) {
      promptInput.disabled = true;
    }
    if (createButton) {
      createButton.disabled = true;
    }
    renderConversations(lastConversationItems);

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    try {
      const payload = await requestJson(
        `/api/ai/v2/conversations/${encodeURIComponent(conversationId)}/turns`,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({prompt}),
          signal: controller.signal,
        },
      );
      const item =
        payload && typeof payload === "object" ? payload.item : null;
      if (
        !payload ||
        payload.success !== true ||
        !item ||
        typeof item.prompt !== "string" ||
        typeof item.response !== "string" ||
        item.conversationId !== conversationId
      ) {
        throw new Error("サーバーから不正な回答データが返されました");
      }

      window.clearTimeout(timeoutId);
      if (promptInput) {
        promptInput.value = "";
      }
      renderTurns([...currentTurns, item]);
    } catch (error) {
      if (timedOut || (error instanceof Error && error.name === "AbortError")) {
        showError(turnError, "応答がタイムアウトしました。再度お試しください。");
      } else if (error && (error.status === 504 || error.code === "AI_TIMEOUT")) {
        showError(turnError, "応答がタイムアウトしました。再度お試しください。");
      } else {
        showError(
          turnError,
          error instanceof Error ? error.message : "質問を送信できませんでした",
        );
      }
    } finally {
      window.clearTimeout(timeoutId);
      isSubmittingTurn = false;
      if (turnSubmitting) {
        turnSubmitting.hidden = true;
      }
      setTurnFormDisabled(!selectedConversationId);
      if (createButton) {
        createButton.disabled = false;
      }
      renderConversations(lastConversationItems);
    }
  };

  if (createForm) {
    createForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      await createConversation();
    });
  }

  if (turnForm) {
    turnForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      await submitTurn();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      void loadConversations().catch((error) => {
        showError(
          conversationListError,
          error instanceof Error ? error.message : "会話一覧を取得できませんでした",
        );
      });
    });
  } else {
    void loadConversations().catch((error) => {
      showError(
        conversationListError,
        error instanceof Error ? error.message : "会話一覧を取得できませんでした",
      );
    });
  }
})();
