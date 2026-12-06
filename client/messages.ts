import { defineTranslations } from "@getpaseo/plugin/client";
import en from "./locales/en.json";
import zhCN from "./locales/zh-CN.json";
import ja from "./locales/ja.json";

export const messages = defineTranslations({
  resources: { en, "zh-CN": zhCN, ja },
});

// The command center takes plain search strings, not translatable message tokens.
export const answerQueueKeywords = [en, zhCN, ja].flatMap(resource => Object.values(resource.answerQueue.keywords));
