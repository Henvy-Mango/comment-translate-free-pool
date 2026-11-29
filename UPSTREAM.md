# Upstream Sync Tracking

本扩展的免费翻译池与各免密钥渠道协议移植自 **[FluentRead](https://github.com/FluentRead/FluentRead)**。后续若上游接口或调度策略发生变化，可对照以下基线版本进行增量同步。

## 当前同步基线

- **Upstream Repository**: https://github.com/FluentRead/FluentRead
- **Upstream Version**: `v0.0.43`
- **Commit SHA**: `969bc3bd41d9c59b5c02a7348b7d5f528e0ddb44` (`969bc3b`)
- **Commit Date**: `2026-11-29 19:46:45 +0800`
- **Commit Subject**: `Merge pull request #1497 from FluentRead/chore/bump-version-0.0.43`
- **Commit URL**: https://github.com/FluentRead/FluentRead/commit/969bc3bd41d9c59b5c02a7348b7d5f528e0ddb44
- **Compare Since Sync**: https://github.com/FluentRead/FluentRead/compare/969bc3bd41d9c59b5c02a7348b7d5f528e0ddb44...main

## 文件对照映射

| FluentRead 上游路径 | 本仓库对应路径 | 说明 |
| --- | --- | --- |
| `src/core/config/freeTranslation.ts` | `src/free/config.ts` | 16 个渠道清单、默认权重与预算边界 |
| `src/services/translation/freeRoutingPolicy.ts` | `src/free/routingPolicy.ts` | 错误分类、指数退避冷却、动态权重与竞速延迟 |
| `src/services/translation/freeWeights.ts` | `src/free/weights.ts` | 分流比例计算与最大余数法 100.0% 归一化 |
| `src/services/translation/freeFallback.ts` | `src/free/fallbackRunner.ts` | 并发队列、智能加速竞速、按序回退、恢复探测与持久化 |
| `src/providers/translation/freeTextChunks.ts` | `src/free/textChunks.ts` | 码点/UTF-16 分块、词界切分、emoji 字素与换行保护 |
| `src/providers/translation/microsoftTransport.ts` | `src/free/providers/microsoft.ts` | 微软 Edge 免费网页翻译协议与 HTML 实体校验 |
| `src/providers/translation/bilibili-free.ts` | `src/free/providers/bilibili.ts` | B站 `Index-Translate-35B-A3B` 协议与 504 逐行回退 |
| `src/providers/translation/free-web.ts` | `src/free/providers/freeWeb.ts` | 腾讯交互翻译、火山翻译、Yandex 免费网页协议 |
| `src/providers/translation/doubao-web.ts` | `src/free/providers/doubaoWeb.ts` | 豆包网页匿名访客初始化与 SSE 流解析（Node fetch 直传 Cookie/Origin/Referer） |
| `src/providers/translation/google.ts` / `googleErrorBody.ts` / `googleRequestGate.ts` | `src/free/providers/google.ts` | Google `translateHtml` / `translate_a/t` / `batchexecute` 与限流队列 |
| `src/providers/translation/free-chinese-web.ts` | `src/free/providers/freeChineseWeb.ts` | 有道网页签名与金山词霸 AES-128-ECB 加解密 |
| `src/providers/translation/mymemory.ts` | `src/free/providers/mymemory.ts` | MyMemory 按 500 UTF-8 字节拆分与额度错误识别 |
| `src/providers/translation/free-extra-web.ts` | `src/free/providers/freeExtraWeb.ts` | Reverso 与 Apertium（含语言对列表负缓存） |
| `src/providers/translation/free-official-web.ts` | `src/free/providers/freeOfficialWeb.ts` | 阿里翻译、ModernMT、Lara、Lingvanex 官方网页接口 |

> 注：未移植 `local-translation`（本地模型）、`chrome-translator`（Chrome 内置 AI）、`deeplx` 与 `lingva` 第三方代理。

## 快速检查上游后续改动

可在本地克隆的 FluentRead 仓库中执行以下命令查看自基线 `969bc3b` 以来与免费翻译相关的提交：

```bash
git fetch origin main
git log 969bc3bd41d9c59b5c02a7348b7d5f528e0ddb44..origin/main --oneline -- \
  src/core/config/freeTranslation.ts \
  src/services/translation/freeRoutingPolicy.ts \
  src/services/translation/freeWeights.ts \
  src/services/translation/freeFallback.ts \
  src/providers/translation/
```
