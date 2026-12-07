# 导演台剧场 · 商业化账号与会员体系架构方案

> 状态：**客户端真实基础架构已落地（零假登录、完全兼容现有 `DT1` 离线与开发流）**；服务端部署、域名采购与支付接入待业务决策确认后启用。

---

## 1. 客户端已实现的基础设施（当前版本可用）

| 模块 | 职责 |
|---|---|
| `src/entitlement-core.js` | 角色与细粒度功能权限矩阵（`edit` / `builtinTemplates` / `aiGeneration` / `projectScreening` / `assetBatch` / `advancedAgentTier` / `maxDevices`）及月度 Token / 生图额度校验接口 |
| `src/account-core.js` | `DT2` 签名离线租约（RSA-3072 RSASSA-PSS）签发与验证，支持服务端时间防回拨、设备绑定、会员有效期与离线宽限期（`leaseExpiresAt`）分层判定 |
| `src/account-service.js` | 主进程账号会话管理（零渲染进程直连，严格保留 CSP `connect-src 'none'`），通过 Electron `safeStorage`（Windows DPAPI）加密保存访问/刷新令牌；未配置正式后端时诚实处于 `local-offline` 模式，绝不做虚假前端登录 |
| `src/membership-service.js` | 无缝融合 `DT1` 永久/离线授权、`DT2` 在线租约与 7 天试用；正式打包环境下封堵 `DIRECTOR_THEATER_DISABLE_REGISTRY=1` 环境变量绕过 |
| `src/ai-agent-engine.js` | 全量记录 AI 每次调用的真实模型、思考档位、输入/推理/输出 Token 与耗时至 `.ai-director/ai-usage.jsonl`，为后续额度计量与对账提供审计账本 |

---

## 2. 推荐服务端技术方案（Hybrid Lease 混合租约架构）

为保留导演台 **“本地文件零上传、离线可创作、低运营成本”** 核心卖点，推荐采用 **轻量无服务器 API + 签名短租约（DT2）**：

### 2.1 部署与成本对比（需由你确认后采购）

| 方案 | 技术栈 | 预估月成本（早期 < 5,000 用户） | 优点 | 注意事项 |
|---|---|---:|---|---|
| **方案 A（国内低延迟优先）** | 腾讯云 SCF / 阿里云 FC + Serverless PostgreSQL（或 Supabase）+ 微信支付/支付宝 | ¥50–¥180/月 | 国内直连稳定、易接国内支付与微信扫码登录 | 需要国内备案域名与企业/个体商户号 |
| **方案 B（轻量全球/独立开发）** | Cloudflare Workers + Cloudflare D1 + LemonSqueezy / Paddle / 爱发电 Webhook | \$0–\$20/月 | 零运维、免备案、内置边缘防护 | 国内部分运营商偶发延迟，需配自定义域名 |

### 2.2 最小化数据库设计（6 张核心表）

1. `users`：`id`, `email_hash`, `phone_hash`, `wechat_openid`, `display_name`, `role`, `status`, `created_at`
2. `sessions`：`id`, `user_id`, `refresh_token_hash`, `device_id`, `expires_at`, `revoked_at`
3. `devices`：`id`, `user_id`, `device_id`, `device_name`, `last_seen_at`, `bound_at`, `unbound_at`
4. `subscriptions`：`id`, `user_id`, `plan_id`, `status`, `starts_at`, `expires_at`, `entitlements_json`, `quota_json`
5. `orders`：`id`, `user_id`, `provider`（wechat/alipay/stripe）, `provider_tx_id`（幂等唯一）, `amount_cents`, `status`, `paid_at`
6. `usage_ledger`：`id`, `user_id`, `device_id`, `period_ym`, `tokens_used`, `images_used`, `updated_at`

### 2.3 核心 REST API 契约（客户端 `src/account-service.js` 已对齐）

- `POST /v1/auth/login` → 校验身份与设备席位，返回 `accountId`, `accessToken`, `refreshToken`, 签名 `leaseToken (DT2)`
- `POST /v1/lease/refresh` → 校验订阅与吊销状态，签发新 `DT2` 租约（建议订阅制离线宽限 14 天，买断制 90 天）
- `GET /v1/devices` / `POST /v1/devices/unbind` → 自助查看与换绑设备（防共享账号可加每月换绑冷却次数）
- `POST /v1/auth/logout` → 吊销当前设备 Refresh Token
- `POST /v1/webhooks/payment` → 支付回调幂等发货

---

## 3. 防篡改与发布前安全建议

1. **启用 Electron Fuses**：在正式商业打包流程接入 `@electron/fuses`（开启 `EnableEmbeddedAsarIntegrityValidation`、`OnlyLoadAppFromAsar`，关闭 `RunAsNode`），并配合 Windows Authenticode 代码签名（已有 `scripts/package-win-signed.cjs`），防止解包修改 `app.asar`。
2. **托管增值能力（终极防破解）**：未来若提供官方代充 AI 额度或云端模板库，将额度扣减与高价值模板下发放至服务端，客户端本地篡改即失去商业意义。
3. **待你确认的商业决策项**（本次未擅自拍板）：
   - 会员等级名称、定价、功能边界与月度 AI/生图额度策略
   - 支付通道选择（微信支付/支付宝商户 vs 爱发电/第三方平台）
   - 后端部署区域与云服务商采购（方案 A 或 方案 B）
