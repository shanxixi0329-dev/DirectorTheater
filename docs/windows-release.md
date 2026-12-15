# Windows 签名发布

在 Windows x64 上安装项目依赖，并使用 Windows 信任的代码签名证书。证书应在当前用户或本机的个人证书存储区内，当前账号能使用其配套私钥。使用硬件令牌时，先按签名服务商的说明连接令牌并安装驱动。[微软代码签名选项](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options)

## 构建和校验

1. 准备本次发布的版本号。用下面的命令查看证书，确认发布者名称，复制对应证书的指纹。

   ```powershell
   Get-ChildItem Cert:\CurrentUser\My, Cert:\LocalMachine\My -CodeSigningCert |
     Select-Object Subject, Thumbprint, NotAfter
   ```

2. 在项目根目录设置刚复制的指纹，然后执行签名打包。

   ```powershell
   $env:DIRECTOR_THEATER_SIGNING_THUMBPRINT = '填入证书指纹'
   npm run package:win:signed
   ```

脚本使用 SHA-256 签名和 RFC 3161 时间戳，检查主程序及安装程序的 Authenticode 签名、证书指纹和时间戳。检查通过后，才会在 `installer-output/signed/<版本与本次构建编号>/release/` 生成可上传的安装程序和 `SHA256SUMS.txt`。签名打包需要能连接时间戳服务。[electron-builder 26 的 Windows 签名说明](https://www.electron.build/v26/docs/features/code-signing/code-signing-win/)

## 上传到 GitHub

1. 用本次生成的安装包试装，核对 Windows 显示的发布者和软件版本。
2. 用对应源码提交创建版本标签，将这次校验通过的安装程序和 `SHA256SUMS.txt` 上传到同一 GitHub Release。如果还要上传其他附件，用最终上传文件生成它们各自的 SHA-256。
3. 核对发布页上的版本、下载文件名和 SHA-256。

## 桌面端更新

每次更新都要同步填写 `src/release-notes.json`，同版本的本机补丁也要更新并打入安装包。`version` 与 package.json 保持一致，`date` 填写更新日期，`changes` 按项写明用户能看到的变化和操作入口。需要补充近期功能时，可放入 `recent`。测试会核对版本、日期和内容。打包后用旧版的隔离用户目录核验首次启动弹窗、确认后重启不再弹出，以及「帮助 → 本次更新内容」离线回看。

本机替换程序并完成校验后，运行 `导演台剧场.exe --show-update-notes` 即可单独弹出本次说明。用户选择「打开导演台」时才加载工作台。未能显示或用户尚未确认时，下次正常启动仍会提醒。

每次正式发布都要升高三段式版本号，标签使用 `v主版本.次版本.修订号`。将 `DirectorTheater-Setup-<版本>-win-x64.exe` 和 `SHA256SUMS.txt` 一起上传，完成核对后再设为 Latest。清单中须有且仅有一条对应公开版 Windows x64 安装包的记录，格式为 64 位十六进制 SHA-256、两个空格、安装包文件名。发布后检查 [最新清单](https://github.com/shanxixi0329-dev/DirectorTheater/releases/latest/download/SHA256SUMS.txt) 及对应标签下的安装包。

带有更新功能的客户端默认启动后检查，此后每 6 小时检查一次。也可以从「帮助 → 检查更新」或「会员与设置 → 软件更新」操作。点击「自动更新」下载并校验安装包，标准安装版可选「退出时安装」，正常关闭全部窗口后会再次校验并打开安装向导。「手动更新」在浏览器打开最新发布页。专用版和免安装版只提供下载、校验和文件定位，请避免用公开包覆盖原目录。

从 V0.1.22 起，客户端优先查询 [GitHub Releases API](https://api.github.com/repos/shanxixi0329-dev/DirectorTheater/releases/latest)，核对正式版标签、文件名、下载地址及安装包的 SHA-256。API 在 7 秒内未响应、被限流或返回信息不完整时，客户端会另用最多 20 秒读取备用清单。V0.1.20 和 V0.1.21 只使用清单，发布时必须保留这份附件。

SHA-256 用于核对文件完整性，发布者身份仍需通过 Windows 代码签名验证。只有已包含此功能的客户端能收到提醒，较旧客户端需要先手动升级一次。单独推送源码不会触发更新。

本地功能测试用 `npm run package:win` 打包。签名版使用独立的输出目录。
