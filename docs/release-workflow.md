# DirectorTheater 开发、打包和发布流程

源码推送和安装包发布分开执行。默认流程不自动推送 Git，也不自动创建 GitHub Release。

## 1. 备份和工作树检查

```powershell
git status --short
$backup = "D:\DirectorTheater\release-backups\$(Get-Date -Format yyyyMMdd-HHmmss)"
New-Item -ItemType Directory -Force $backup | Out-Null
Copy-Item package.json,package-lock.json,src,scripts,docs,website $backup -Recurse
```

同时保留用户已有 `output\`、`work\` 和历史备份，不删除资料。

正式发布前提升三段版本号，同步锁文件、更新说明和所有受版本检查的文件，核对日期与变更记录。测试构建不得覆盖同版本公开包。

## 2. 检查、测试和 UI 验证

```powershell
npm run check
npm test
npm run preflight
node scripts/verify-directortheater.cjs --doctor
npm.cmd run verify:ui
```

若改动触及窗口、渲染器或用户流程，至少完成一个真实 Electron Journey，并保留 `work\pstack-evidence`。

## 3. 生成 Windows x64 安装包

在仓库根目录逐条运行，任一步失败立即停止。

```powershell
$dir = "work/build-$(Get-Date -Format yyyyMMdd-HHmmss)"
npm.cmd run package:win -- "--config.directories.output=$dir"
if ($LASTEXITCODE) { throw "Build failed" }
npm.cmd run verify:package -- $dir
if ($LASTEXITCODE) { throw "Package mismatch" }
```

签名发布改用 `npm.cmd run package:win:signed`，将 $dir 指向本轮 `installer-output/signed/<版本-随机串>/build` 后执行同一校验。复核安装包和主程序的 Authenticode 签名。校验脚本逐文件比对源码与 app.asar，排除旧会员模块和私有模板，输出归档哈希并生成或核对 SHA256SUMS.txt。

## 4. 安装验收

在隔离测试机安装。用 `Get-FileHash -Algorithm SHA256` 比较安装目录 resources/app.asar 与本轮 win-unpacked/resources/app.asar。确认版本、首次弹窗和再次启动、离线新建保存重开、远程只读拒写、设置与更新。保存测试结果和日志。

## 5. 源码同步与独立发布

复核 git diff 与新增文件，按授权提交、推送源码并记录提交 SHA。另获发布授权后，按 [Windows 发布约定](windows-release.md) 从该提交创建新标签和草稿，上传安装包和 SHA256SUMS.txt。下载回验哈希、文件名、版本和签名，再设为 Latest。核对更新接口和官网链接，保留提交号、安装包和 ASAR 哈希、测试日志与已知限制。官网部署单独执行，并确认旧账号页面已下线。

## 6. 回滚

异常时暂停分发，恢复上一个已验证的 Latest 和下载入口。客户端不会自动降级。先备份项目和配置，在隔离环境验证旧版兼容性，再按授权恢复旧包或发布更高版本修复。不得覆盖旧标签或同名公开附件。
