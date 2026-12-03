import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "reports/**",
      "**/.vscode-test/**",
      "**/dist-test/**",
      "site/**",
      "coverage/**",
      "labssegundaUNidad/**",
      ".features-gen/**",
      ".stryker-tmp/**",
      "benchmark/results/**",
      "docs/RUP/**",
      "si784-2026-ii-si784-2026-ii-proyecto-group-13/**",
      "si784-2026-ii-si784-2026-ii-u3-lab01-angelhc123/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,js,mjs}"],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
);
