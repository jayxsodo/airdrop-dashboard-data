# 空投监控看板

单页网页应用，手机 / 电脑均可打开。数据唯一事实源是 Muse 维护的两个 JSON（托管在 GitHub raw），页面打开时自动拉取最新版。

## 文件结构

```
Airdrop Board/
├── index.html          # 页面入口
├── css/
│   └── style.css       # 样式（深色/浅色跟随系统，移动端抽屉式导航）
├── js/
│   ├── app.js          # 全部逻辑：拉取/缓存/种子三级回落、列表、详情、信息源、导入
│   └── seed-data.js    # 内置种子数据（由 data/*.json 生成，仅离线无缓存时回落）
└── data/
    ├── projects.json   # 种子副本（12 个项目）
    └── sources.json    # 种子副本（8 个信息源）
```

## 数据回落逻辑

1. 打开页面 → `fetch(raw 链接 + '?v=' + Date.now())`（cache-buster 防 CDN 缓存）
2. 成功 → 渲染并写入 localStorage，顶部显示「数据更新于 …」
3. 失败 → 用 localStorage 缓存渲染，顶部黄条「⚠ 离线缓存 + 上次更新时间」
4. 再失败 → 用内置种子数据渲染，顶部灰条「⚠ 内置种子数据」

另外提供「刷新数据」按钮（手动重新拉取）和「导入 JSON」按钮（粘贴文本或上传 .json，覆盖本地缓存并立即渲染）。

数据地址（如需修改，改 `js/app.js` 顶部两行即可）：

```js
DATA_URL_PROJECTS = https://raw.githubusercontent.com/jayxsodo/airdrop-dashboard-data/main/projects.json
DATA_URL_SOURCES  = https://raw.githubusercontent.com/jayxsodo/airdrop-dashboard-data/main/sources.json
```

## 部署（手机可访问）

纯静态站，无后端。任选一种：

- **GitHub Pages**：把本目录推到一个仓库 → Settings → Pages → Deploy from a branch → 选 main / root。几分钟后得到 `https://<用户名>.github.io/<仓库名>/`。
- **Vercel**：`vercel` CLI 或网页导入仓库，零配置直接上线，得到 `https://xxx.vercel.app`。
- **Netlify / Cloudflare Pages**：同上，拖入目录或绑仓库即可。

本地预览：`python3 -m http.server 8000` 后访问 `http://localhost:8000`（手机同局域网可访问 `http://<电脑IP>:8000`）。

## 约定

- 所有时间均为北京时间字符串，页面原样展示，不做时区换算。
- 页面不收集、不上传任何用户输入，不含任何 API Key；钱包地址按 JSON 里的截断形式展示。
- 「告诉 Muse」按钮只负责复制标准消息并打开 muse.ai，需手动在 Muse App 中粘贴发送。
