import bash from "@shikijs/langs/bash";
import css from "@shikijs/langs/css";
import diffLanguage from "@shikijs/langs/diff";
import html from "@shikijs/langs/html";
import javascript from "@shikijs/langs/javascript";
import json from "@shikijs/langs/json";
import jsx from "@shikijs/langs/jsx";
import markdownLanguage from "@shikijs/langs/markdown";
import python from "@shikijs/langs/python";
import tsx from "@shikijs/langs/tsx";
import typescript from "@shikijs/langs/typescript";
import yaml from "@shikijs/langs/yaml";
import githubDark from "@shikijs/themes/github-dark";
import githubLight from "@shikijs/themes/github-light";
import type MarkdownIt from "markdown-it";
import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

export const installTranscriptHighlighting = async (
  markdown: MarkdownIt
): Promise<void> => {
  const highlighter = await createHighlighterCore({
    engine: createJavaScriptRegexEngine(),
    langs: [
      bash,
      css,
      diffLanguage,
      html,
      javascript,
      json,
      jsx,
      markdownLanguage,
      python,
      tsx,
      typescript,
      yaml,
    ],
    themes: [githubDark, githubLight],
  });
  const defaultFence = markdown.renderer.rules.fence;
  const languages = new Set(highlighter.getLoadedLanguages());
  markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const language = token?.info.trim().split(/\s+/u)[0] ?? "text";
    if (
      token === undefined ||
      (language !== "text" && !languages.has(language))
    ) {
      return defaultFence?.(tokens, index, options, env, renderer) ?? "";
    }
    return highlighter.codeToHtml(token.content, {
      defaultColor: false,
      lang: language,
      themes: { dark: "github-dark", light: "github-light" },
    });
  };
};
