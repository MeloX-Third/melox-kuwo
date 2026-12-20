# MeloX 酷我音乐

通过 MeloX 的音乐源插件页导入 `.melox-plugin`。提供访客搜索、公开音频地址解析和行同步歌词。搜索不携带私库凭据，较宽的分页按上游 50 条窗口还原偏移，不合并缺页或总数冲突的结果。开发版已接入宿主手机号登录与同账号个人歌单读取；旧数据关联和真实服务仍待联调。媒体只接受清单列出的 HTTPS 域名。

运行 `npm test` 验证模拟响应。运行 `npm run build` 生成 `dist/melox-kuwo-0.2.0.0.melox-plugin`。

插件源码使用 GPL-3.0-only。打包脚本沿用 [melox-unm-resolver](https://github.com/MeloX-Third/melox-unm-resolver)，适用 `BUILD-SCRIPT-LICENSE`。
