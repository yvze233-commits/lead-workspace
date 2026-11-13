# 内置第三方运行时

本包保留第三方组件名称与许可，不将其视为本项目原创。具体许可文件位于 runtime/licenses；各组件内嵌的第三方声明仍随二进制和资源保留。

| 组件 | 版本 | 来源 | 许可文件 |
|---|---|---|---|
| Node.js Windows x64 | 24.22.1 | 本机现有 Node.js 运行时；https://nodejs.org/ | runtime/licenses/node-LICENSE.txt（官方 v24.22.1 LICENSE） |
| xiaohongshu-mcp Windows x64 | 2.7.4 | 本机现有执行器；https://github.com/xpzouying/xiaohongshu-mcp | runtime/licenses/xiaohongshu-mcp-LICENSE.txt（Apache-2.0） |
| 执行器配套 Chromium 浏览器 | 148.0.7778.215 | 本机执行器已下载的浏览器目录；上游分发 https://cdn.one-world.ai/browsers/148.0.7778.215/windows-x64.zip | runtime/licenses/chromium-LICENSE.txt；组件内嵌第三方声明 |

没有修改第三方二进制。本项目增加启动、停止、回环监听、本机鉴权和独立账号存储的封装。runtime-manifest.json 记录包内运行时每个文件的大小和 SHA256，用于确认解压内容完整，不代表第三方代码安全审计。

浏览器文件已包含，首次启动不需要再下载浏览器。业务 API、平台页面、登录二维码和总部同步仍需要网络。
