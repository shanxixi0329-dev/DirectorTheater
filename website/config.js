'use strict';

// 导演台剧场官网静态配置（托管在 GitHub Pages，公开仓库仅放公开地址，绝不写任何密钥）
// 部署完免费云端后端（Render / Hugging Face Spaces）后，将 apiBaseUrl 改为你的后端 HTTPS 地址即可打通登录注册。
window.DT_SITE_CONFIG = {
  // 例如: 'https://director-theater-account.onrender.com'（留空时仅展示官网与下载，登录页会提示先配置后端地址）
  apiBaseUrl: '',
  downloadVersion: 'V0.1.18',
  downloadUrl: 'https://github.com/shanxixi0329-dev/DirectorTheater/releases',
  downloadNotes: '支持 Windows 10 / 11 (64 位)。本地剧本与工程文件完全保存在你的电脑中，安装后登录邮箱账号即可同步会员权益。',
  purchaseUrl: '',
  purchaseLabel: '获取兑换码 / 购买会员',
  contactWechat: '',
  contactNote: 'Plus ¥7/月（2台设备）· Pro ¥50/年（3台设备）· 永久会员 ¥99（5台设备）。获取兑换码后在个人中心或桌面端输入即可即时升级。'
};
