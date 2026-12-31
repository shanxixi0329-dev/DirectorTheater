# DirectorTheater 测试流程

## 分层检查

```powershell
npm run check
npm test
npm run preflight
```

`check` 验证源码和发布文件完整性，`test` 执行 Node 测试套件，`preflight` 执行发布前门禁。

## 隔离自动回归

运行 `npm.cmd run verify:ui`。隐藏的 Electron 窗口通过 DOM 点击偏好、快捷键、远程访问、软件更新和新建向导。随后经 IPC 创建临时项目、修改类型、保存并重开。公开包缺少私有模板时列表可为空。核查 `work/pstack-evidence/qa-*/result.json` 及 `wizard.png`。这项检查未覆盖鼠标填写向导、实际安装和远程联机。

## 真实 Electron UI

```powershell
$env:DIRECTOR_THEATER_VERIFY_RUN = "ui-$(Get-Date -Format yyyyMMdd-HHmmss)"
node scripts/verify-directortheater.cjs --doctor
node scripts/verify-directortheater.cjs --launch
```

然后按 `.cursor\skills\verify-directortheater\features` 执行真实 Journey。证据放在 `work\pstack-evidence\<run-id>`，完成后执行 `node scripts/verify-directortheater.cjs --cleanup`。

## 证据标准

必须同时保存启动版本、动作、结果、截图或文本快照、日志和副作用检查。`npm test` 或 `--smoke` 通过时不能写成 UI 通过。
