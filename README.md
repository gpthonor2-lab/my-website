# 审美积累 · 合规素材工作台

本项目是面向 Meta 与 TikTok 广告素材的本地工作台。`server.js` 提供本地 OCR、策略检测和图片服务代理；公开的 `docs/` 目录是 GitHub Pages 静态预览版。

## 本地运行

需要 Node.js 20+。

```bash
npm test
npm start
```

打开 `http://127.0.0.1:4173/`。API 密钥通过页面输入或服务端环境变量提供，不要写入源码。

## GitHub Pages

Pages 只托管 `docs/` 静态文件，不能运行 Node 后端或 macOS Vision OCR。因此公开地址可用于查看界面、上传素材预览和阅读规则提示；需要本地 OCR 或图片生成时，请运行本地服务。

页面内的静态版提示是有意保留的，避免把 GitHub Pages 当成完整后端服务使用。
