# SpotWave

一个托管在 **GitHub Pages** 的移动端优先静态音乐播放器：直接粘贴 **Spotify 公开歌单 / 专辑 / 单曲链接**（免登录、免 Spotify Premium），自动匹配免费音频源播放，并针对 **iOS Safari 与 Android 手机浏览器后台播放 & 锁屏切歌** 做了专门优化。

- 在线访问（GitHub Pages）：`https://czgbubble.github.io/spotwave/`

## 核心特性

- **免登录导入公开 Spotify 链接**：支持 `open.spotify.com/playlist/...`、`/album/...`、`/track/...`（含 `/intl-ja/` 等地区前缀与 `spotify.link` 短链），导入后自动缓存在本地。
- **手机后台播放 & 锁屏控制**：
  - 使用原生单 `<audio>` 实例播放 MP3 / M4A (AAC) 音频直链（不使用会在锁屏时暂停的 YouTube iframe）。
  - 提前预解析下 1~2 首歌曲音频地址，在 iOS Safari 锁屏触发 `ended` 时同步无缝切下一首。
  - 完整接入 `Media Session API`，支持锁屏界面封面、歌名、进度与线控/蓝牙耳机上下首切歌。
  - 支持 PWA 添加到手机主屏幕，Service Worker 严格跳过音频 `Range` 请求避免 iOS 音频中断。
- **多免费音源自动匹配 + 手动换源**：
  - 内置多音源智能打分匹配与自动回退（GD 音乐台多源 / JioSaavn / Invidious / Audius），支持单曲一键「换源」。
  - 附带定时关闭（Sleep Timer）与 LRCLIB 同步滚动歌词。

## 1 分钟免费部署 Cloudflare Worker（推荐）

由于浏览器 CORS 限制，建议部署附带的免费 Cloudflare Worker（免费额度每天 10 万次请求），以稳定解析所有公开 Spotify 链接、解锁全部免费音源，并提供兼容 iOS Safari 拖动进度与后台续播的 HTTP `Range` 音频流转发：

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/) → 左侧 **Workers & Pages** → **Create** → **Create Worker** → 点 **Deploy**。
2. 点击 **Edit code**，将本仓库的 [`worker/worker.js`](./worker/worker.js) 完整代码粘贴覆盖，点击右上角 **Deploy**。
3. 打开 SpotWave 页面右上角 **「配置 Worker」**，填入你生成的 `https://xxx.workers.dev` 地址并点击 **「保存并测速」** 即可。

> 也可直接使用 Wrangler CLI 部署：
> ```bash
> cd worker
> npx wrangler deploy
> ```

## 手机端后台播放建议

- **iPhone (Safari)**：打开页面后点击底部分享图标 → **「添加到主屏幕」**，从桌面图标打开使用，锁屏和切到后台均可连续播放。
- **Android (Chrome / Edge)**：直接播放即可在通知栏与锁屏界面切歌，同样支持添加到主屏幕作为独立 App 使用。

## 致谢与声明

- 部分免费音源接口鸣谢 [GD 音乐台 (music.gdstudio.xyz)](https://music.gdstudio.xyz/)、JioSaavn 社区接口、Invidious、Audius 及 [LRCLIB](https://lrclib.net/)。
- 本项目仅供个人学习与技术交流，请勿用于商业用途。音乐版权归各平台与原作者所有。
