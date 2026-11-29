# Comment Translate Free Pool

为 VS Code **[comment-translate](https://github.com/intellism/vscode-comment-translate)** 插件提供移植自 **[FluentRead](https://github.com/FluentRead/FluentRead)** 的**免费翻译服务（Free Translation Service）**翻译源（仓库地址：[comment-translate-free-pool](https://github.com/Henvy-Mango/comment-translate-free-pool)）。

无需填写任何 API Key、Token 或本地模型，内置 **16 个官方免密钥直连翻译通道**，支持**智能加速分流**、**优先顺序故障切换**、**延迟备用竞速**、**指数退避冷却**以及可视化渠道管理面板。

## 功能特性

- **双分流模式**：
  - **智能加速（`balanced`，默认）**：基于各渠道的近期成功率、响应耗时与在途负载动态加权分流，慢请求自动触发备用竞速，失败自动换线。
  - **优先顺序（`sequential`）**：严格按照用户设定的渠道顺序依次尝试，失败后自动切换到下一个已开启的渠道。
- **16 个免密钥官方直连渠道**（不含本地模型、Chrome 内置 AI、DeepLX 或 Lingva 第三方代理）：
  1. 微软翻译（`microsoft`）
  2. B站翻译（`bilibiliFree`，`Index-Translate-35B-A3B`）
  3. 腾讯交互翻译（`transmart`）
  4. 火山翻译（`volcengineFree`）
  5. 豆包网页翻译（`doubaoWeb`，实验）
  6. 谷歌翻译（`google`）
  7. 有道网页翻译（`youdaoFree`）
  8. 金山词霸（`icibaFree`）
  9. Yandex（`yandexFree`）
  10. MyMemory（`myMemory`）
  11. Reverso（`reversoFree`，实验）
  12. Apertium（`apertiumFree`，不支持中文，在中文翻译多路模式中自动跳过）
  13. 阿里翻译（`alibabaFree`）
  14. ModernMT（`modernMtFree`）
  15. Lara（`laraFree`）
  16. Lingvanex（`lingvanexFree`）
- **可视化渠道配置面板 & 快捷命令**：
  - 打开可视化设置面板单独启停渠道、调整顺序、查看实时分流权重与冷却状态、单路/全池测试连通性。

## 使用方法

1. 确保已安装 **[comment-translate](https://github.com/intellism/vscode-comment-translate)**。
2. 在 VS Code 命令面板中执行 **`Comment Translate: Change translation source`**（更改翻译源），选择 **`Free Translation Service (免费翻译服务)`**。
3. 通过以下任意方式管理免费翻译渠道与分流策略：
   - 命令面板执行 **`Free Translate: Open Settings & Channel Pool (免费翻译服务设置)`** 打开图形化设置面板（支持开关、排序、测试、重置状态）。
   - 命令面板执行 **`Free Translate: Select Enabled Channels (选择免费翻译渠道)`** 快速多选渠道。
   - 命令面板执行 **`Free Translate: Select Routing Mode (选择分流模式)`** 切换智能加速 / 优先顺序。
   - 在 VS Code `settings.json` 中配置 `commentTranslateFree.*`。

## 配置项 (`settings.json`)

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `commentTranslateFree.mode` | `"balanced"` | 分流模式：`"balanced"`（智能加速）或 `"sequential"`（优先顺序） |
| `commentTranslateFree.enabledProviders` | 全部 16 个渠道 | 启用的渠道 ID 列表及 `sequential` 模式尝试顺序 |
| `commentTranslateFree.timeoutMs` | `5000` | 单路请求超时（毫秒，范围 `1000`–`15000`） |
| `commentTranslateFree.cooldownMs` | `60000` | 瞬时故障基础冷却时间（毫秒，范围 `1000`–`300000`） |
| `commentTranslateFree.myMemoryEmail` | `""` | 可选：填写邮箱以提高 MyMemory 每日免费字符额度 |

## 开发与测试（仅使用 pnpm）

```bash
pnpm install
pnpm run check-types
pnpm run lint
pnpm test
pnpm run compile
pnpm run package
```

## 上游同步版本 (Upstream Sync)

- **上游仓库**：[FluentRead/FluentRead](https://github.com/FluentRead/FluentRead)
- **同步版本**：`v0.0.43`（Commit [`969bc3b`](https://github.com/FluentRead/FluentRead/commit/969bc3bd41d9c59b5c02a7348b7d5f528e0ddb44)，2026-11-29）
- **变更对比链接**：[查看自 v0.0.43 以来的上游改动](https://github.com/FluentRead/FluentRead/compare/969bc3bd41d9c59b5c02a7348b7d5f528e0ddb44...main)
- **文件映射与同步说明**：详见 [UPSTREAM.md](./UPSTREAM.md)
