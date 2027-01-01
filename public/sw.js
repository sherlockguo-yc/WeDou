// 用于满足 PWA 可安装性（Android Chrome 安装为独立应用 / WebAPK）的最小 Service Worker。
// 不缓存任何响应：页面数据始终走网络，部署后不会展示旧版本，也不会缓存登录态与 API 数据。
// 本文件同时部署在根域（N150）和 /WeDou/ 子路径（GitHub Pages），由注册方按 base 决定 scope。
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
