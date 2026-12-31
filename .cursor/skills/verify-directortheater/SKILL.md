---
name: verify-directortheater
description: "验证 DirectorTheater Electron 桌面应用的真实工作台、项目工作流和发布前状态。需要证明桌面 UI 行为时使用。"
---
# DirectorTheater 验证技能

这是 DirectorTheater 主仓库的项目级验证技能。主验证对象是 Electron 桌面应用，独立管理端 `D:\DirectorTheater-Admin` 不在本技能范围内。

## 隔离自动回归

运行 `npm.cmd run verify:ui`。隐藏的 Electron 窗口通过 DOM 点击偏好、快捷键、远程访问、软件更新和新建向导。随后经 IPC 创建临时项目、修改类型、保存并重开。公开包缺少私有模板时列表可为空。核查 `work/pstack-evidence/qa-*/result.json` 及 `wizard.png`。这项检查未覆盖鼠标填写向导、实际安装和远程联机。

## Launch

在 `D:\DirectorTheater\source` 执行。每次运行使用独立用户数据目录。

```powershell
$env:DIRECTOR_THEATER_VERIFY_RUN = "ui-$(Get-Date -Format yyyyMMdd-HHmmss)"
node scripts/verify-directortheater.cjs --launch
```

脚本创建 `work\pstack-evidence\$env:DIRECTOR_THEATER_VERIFY_RUN\user-data`，设置 `DIRECTOR_THEATER_QA_USER_DATA` 后启动普通 Electron。准备完成的标志是出现标题包含 `制作总览 · 导演台剧场 V` 的真实窗口，页面可看到 `制作总览`、`项目文件`、`审片意见`。

`--smoke` 只用于内部 Doctor 检查。它会完成内部检查后退出，不能代替真实 UI 启动和操作。

## Doctor

```powershell
node scripts/verify-directortheater.cjs --doctor
npm run preflight
```

Doctor 检查版本、Node 环境和源码完整性。`preflight` 另外检查单元测试、版本一致性、敏感字符串、发布文档、链接图片、打包排除和 CSP。

## Drive

使用 AgentMouse 或已接入的桌面浏览器通道观察真实窗口。窗口句柄必须来自当前运行，不能用坐标猜测，也不能驱动用户正在使用的实例。

首个无数据前置的 Journey 是 `features/app-launch.md`。确认真实窗口后依次检查 `制作总览`、`项目文件`、`审片意见` 和设置入口文案。项目数据 Journey 需要选择可写项目根目录，再按 feature 文件执行。

稳定入口使用可见文本或页面语义定位，包括 `制作总览`、`生成`、`自动制作`、`项目文件`、`编辑与检查`、`素材`、`人物关系网`、`审片`、`审片意见`、`项目规则`、`项目初审`、`打开项目`、`保存意见`、`导出 Excel` 和 `导出网页`。

## Evidence

证据统一写入 `D:\DirectorTheater\source\work\pstack-evidence\<run-id>`，清理进程后仍须保留。至少包括 `run.json`、`doctor.json`、`electron.pid`、Electron stdout/stderr、启动后的窗口截图和页面文本快照、Journey 动作记录、导出文件路径、大小和 SHA-256。

证据必须来自真实用户路径，并同时记录动作和结果。单元测试、`--smoke`、内部函数调用和只看最终截图都不能替代 UI 证据。外部服务受限时记录边界和实际跳过内容。

## Cleanup

只清理本次脚本写入的 PID，不能按进程名结束 Electron，也不能删除 evidence 目录。

```powershell
node scripts/verify-directortheater.cjs --cleanup
Get-Process -Id (Get-Content work\pstack-evidence\$env:DIRECTOR_THEATER_VERIFY_RUN\electron.pid) -ErrorAction SilentlyContinue
Test-Path work\pstack-evidence\$env:DIRECTOR_THEATER_VERIFY_RUN\run.json
```

第二条命令没有输出才表示本次主进程已退出。最后一条必须为 `True`。

## Helpers

可执行 helper 是 `scripts/verify-directortheater.cjs`。

```powershell
node scripts/verify-directortheater.cjs --doctor
node scripts/verify-directortheater.cjs --launch
node scripts/verify-directortheater.cjs --cleanup
```

额外的用户操作按 features 逐项验证。

## 运行边界

- `npm test` 是 Node 单元测试，不能证明 Electron UI。
- `npm run check` 是静态和源码完整性检查。
- `npm run preflight` 是发布前门禁。
- 空隔离目录只能证明应用工作台和导航加载，不能证明项目内剧本编辑、审片意见保存或导出。
- 功能入口变化后同步修改 `features`，并运行 `/maintain-verification-skill`。
