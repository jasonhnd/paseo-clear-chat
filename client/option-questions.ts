/**
 * The option-card parser lives in `shared/` because the plugin server also reads past agent
 * replies: the decision ledger pairs a person's answer with the card it answered. A server
 * module may not import anything under `client/` (the host refuses a plugin whose server
 * bundle pulls in the client runtime), so the one implementation moved and this path keeps
 * every existing client import working.
 */
export * from "../shared/option-questions";
