import {Router} from "express";
import {
  getConversationTurns,
  getConversations,
  postConversation,
  postConversationTurn,
} from "./aiV2Controller";

export const aiV2Router = Router();

aiV2Router.get("/conversations", getConversations);
aiV2Router.post("/conversations", postConversation);
aiV2Router.get(
  "/conversations/:conversationId/turns",
  getConversationTurns,
);
aiV2Router.post(
  "/conversations/:conversationId/turns",
  postConversationTurn,
);
