# Change Log

All notable changes to the "comment-translate-free-pool" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

## [0.2.0] - 2026-11-30

### Added
- Ported the **16-channel official keyless Free Translation Pool** from FluentRead `v0.0.43` (`969bc3b`), covering Microsoft, Bilibili (`Index-Translate-35B-A3B`), Tencent TranSmart, Volcengine, Doubao Web, Google (`translateHtml` / `translate_a/t` / `batchexecute`), Youdao Web, iCIBA, Yandex, MyMemory, Reverso, Apertium, Alibaba, ModernMT, Lara, and Lingvanex.
- Added **Smart Acceleration (`balanced`)** and **Priority Order (`sequential`)** routing modes with dynamic performance-weighted load balancing, delayed hedging, error classification, exponential backoff cooldowns, single-probe recovery, and `globalState` health persistence.
- Added interactive **Webview Settings Panel** (`commentTranslateFree.openSettings`) and QuickPick/command-palette actions (`selectProviders`, `selectMode`, `resetHealth`) plus `commentTranslateFree.*` configuration settings.
- Added [UPSTREAM.md](UPSTREAM.md) to track the FluentRead `v0.0.43` (`969bc3b`) baseline and file mappings, and updated the extension icon (`image/logo.png`, `256×256`).

### Changed
- Renamed project to `comment-translate-free-pool` (`Comment Translate Free Pool`).
- Migrated extension and tests to native **ESM** (`"type": "module"`, `engines.vscode: ^1.100.0`, `esbuild` ESM output to `dist/extension.js`).
- Modernized toolchain to TypeScript 6.0, ESLint 10 flat config (`eslint.config.mjs`), `@vscode/vsce` v4, and a `pnpm`-only workflow without problem matchers.

### Removed
- Removed the legacy standalone `transmart` translator (`src/transmart.ts`) and old compatibility entry.
- Removed `.eslintrc.json`, `package-lock.json`, and `.vscode/settings.json`.
