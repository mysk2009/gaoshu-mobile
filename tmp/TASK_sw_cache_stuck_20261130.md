# 任务：手机端 App 永远拿不到新版本（Service Worker 缓存挡死）

项目：`D:/_scratch/gaoshu-mobile`

## 事实（已确认）

- 手机浏览器直接访问 `https://gaoshu-mobile.onrender.com/bank` → **正常**，题库 1520 道、难度是新分布。
- 同一台手机用 APK（WebView 壳）打开 → **还是 1000 多道、旧难度**，彻底关掉 App 重开也一样。
- 结论：线上产物没问题，是 **App 内的 Service Worker / WebView 缓存**一直命中旧版，导致所有前端更新对 App 用户完全不生效。

## 现状代码（`public/sw.js`）

- `CACHE_NAME = 'gaoshu-mobile-v8'`（安装时预缓存了一些资源，包括 `seed-version.json`）
- fetch 路由：
  - navigate → `networkFirst`
  - js → `networkFirst`
  - **`seed-questions.json` 走 `cacheFirst`**
  - 其它 → `networkFirst`
- 已有 `skipWaiting()` 与 `clients.claim()`

问题：只要用户设备上活着一个旧 SW，且 `seed-version.json` 被它缓存住，
前端读取的版本号就永远是旧的 → 差集合并逻辑认为"已是最新" → 永不更新。

## 要做的

### 1. 旧缓存整批作废
`CACHE_NAME` 升到 `gaoshu-mobile-v9`，并在 `activate` 里清掉所有 `gaoshu-mobile-` 前缀的旧缓存（现有逻辑已有，确认它对 v9 生效）。

### 2. 关键请求一律网络优先
- `seed-version.json`：**必须 network-first，且失败时不要回退到旧缓存里的版本号**（宁可当作"取不到"，让业务层维持现状）。
- `seed-questions.json`：改为 **network-first**（缓存只作为离线兜底）。
- `index.html`（navigate）：保持 network-first（已经是）。
- 所有 `index-*.js` / `index-*.css`：保持 network-first（已经是）。

### 3. 新版本立刻接管
- `install` 里 `skipWaiting()` 保留；
- `activate` 里 `clients.claim()` 保留；
- 前端在主入口监听 `controllerchange`，**一旦发生就 `location.reload()` 一次**（用个标记防止无限刷新）。

### 4. 再给一个手动出口
在设置页加一个「强制检查更新」按钮（或已有的"检查更新"入口），点击后：
- `registration.update()` 检查新 SW；
- 如果当前有 waiting/installing，就发 SKIP_WAITING 并重载；
- 同时清掉本 SW 缓存（`caches.delete`），保留 IndexedDB（作答记录）不动。

**注意：绝不能清 IndexedDB**，作答记录必须保留。

### 5. 验收（必须给证据）

用真实浏览器（模拟 App 场景：先装旧 SW、缓存旧 seed，再发布新版本）验证：

1. 第一次打开：记录 SW 版本（v9）、读到的 `seed-version.json` 是否走网络（贴 network 记录，证明不是 from service worker cache）；
2. 模拟"已有旧缓存"（手动往 v9 之前的缓存里塞一份旧 `seed-version.json`），再打开：
   - 报告实际读到的版本号；
   - 报告是否触发了 reload / 是否清掉了旧缓存。
3. 断言：连续两次启动（版本相同）第二次不会重复下载 1.74MB 全量 seed。
4. 断言：清缓存操作后 IndexedDB 里的 attempts 条数不变（贴前后数字）。

## 禁区

- 不清 IndexedDB、不删用户作答记录、不动账号/Key/设置。
- 不改推荐算法、做题/判分逻辑、档案逻辑。
- 不改桌面端仓库。
- 不构建、不部署、不 commit。

## 交付

1. sw.js 的 diff（v9、路由策略改动、activate 清理）。
2. 前端 `controllerchange` 重载的实现位置。
3. 「强制检查更新」按钮在哪、做了什么。
4. 上面四组验收证据。
5. `git diff --stat`。
6. 不构建、不部署、不 commit。
