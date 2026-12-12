# 荔枝里的房间 · Lychee Room / Tactile Squish

**在线试玩：<https://liguanglin622.github.io/YX-2612/>**

一个用 **Vite + TypeScript + Three.js** 搭建的「荔枝里的房间」交互场景。用户提供的荔枝房间 3D 图作为可呼吸的游戏背景，前景是一颗可揉捏、可掰开的实时 3D 荔枝。

按住外壳时，表面会在指针下产生局部凹陷、整体压扁和压力环反馈；松手后脆壳裂成 14 片飞散。继续按住半透明果肉拖拽，表面会产生高斯形变、湿亮高光和回弹水珠，松手后由阻尼弹簧带回 Q 弹手感。也可以打开笔记本摄像头，用 **MediaPipe Hand Landmarker** 的拇指—食指捏合手势完成同一套动作。

![荔枝里的房间](docs/preview-room.jpg)

| 揉捏脆壳 | 果肉压扁 / 水珠 | 掰开脆壳 |
| --- | --- | --- |
| ![揉捏脆壳](docs/preview-press-room.jpg) | ![果肉压扁](docs/preview-squish-room.jpg) | ![掰开脆壳](docs/preview-cracked-room.jpg) |

> 背景图来自用户提供的「荔枝房间」视觉资产；前景荔枝、碎片、果肉形变与粒子均由 WebGL 实时生成。

## 快速开始

要求 **Node.js `^20.19.0` 或 `>=22.12.0`**（Vite 8）。

```bash
pnpm install
pnpm dev
```

打开终端里显示的地址（默认 <http://localhost:5173>）。

**macOS 一键启动**：双击项目根目录的 `启动.command`。它会检查依赖、启动 Vite 并自动打开浏览器；关闭弹出的终端窗口即可停止服务。如果双击被系统拦截，右键文件 → 打开。

也可以手动运行：

```bash
cd "/Users/liguanglin/Desktop/harness-首次测试/litchi-squish"
pnpm dev
```

```bash
pnpm build     # 类型检查 + 生产构建，输出到 dist/
pnpm preview   # 本地预览生产构建
```

> 摄像头只在 `localhost` 或 HTTPS 页面可用。部署到局域网/线上时请配置 HTTPS；否则摄像头按钮会提示不可用并自动回退到鼠标 / 触控。

## 怎么玩

- **按住 / 轻触荔枝**：外壳在指针下凹陷、整体轻轻压扁，压力环随捏合时长增长；松手后脆壳碎裂，同时播放 Web Audio 合成的「咔嚓」声。
- **按住果肉拖动**：拖拽点附近会拉伸 / 凹陷，壳内果肉表面变得更湿亮；松手时回弹并溅出几颗小水珠。
- **摄像头按钮**：请求摄像头权限并加载本地 MediaPipe 模型。
  - 张开手掌：屏幕上的红点跟随手掌移动。
  - 拇指与食指捏合：若红点悬停在脆壳上，先揉捏再松开掰开；若悬停在果肉上则抓住并拖拽，张开即释放回弹。
- **重置**：荔枝重新长好。
- **声音**：开关音效（首次交互后才创建 AudioContext）。
- 快捷键：`R` 重置 · `M` 静音 · `C` 摄像头 · `Esc` 关闭摄像头。
- 桌面端：拖拽旋转 / 滚轮缩放。移动端：单指旋转 / 双指缩放。

## 工程结构

```text
litchi-squish/
├─ index.html                 # HUD、加载层、摄像头小窗
├─ public/
│  ├─ models/
│  │  ├─ litchi.glb           # 优化后的荔枝模型（1.6 MB）
│  │  └─ hand_landmarker.task # MediaPipe 手势模型（7.5 MB，首次开摄像头才加载）
│  └─ mediapipe/wasm/         # MediaPipe WASM（首次开摄像头才加载）
├─ src/
│  ├─ main.ts                 # 装配、主循环、指针 / 手势映射、降级与提示
│  ├─ scene.ts                # 透明 WebGL 舞台、灯光、柔影、相机、OrbitControls
│  ├─ assets/                 # 用户提供的荔枝房间背景图（构建时压缩）
│  ├─ litchi.ts               # GLB 加载、Shell / Flesh / Seed 两层结构、材质
│  ├─ fracture.ts             # 预切碎片、飞散、重力、阻尼、淡出、火花
│  ├─ shellSquish.ts          # 脆壳顶点着色器凹陷 + 挤压弹簧
│  ├─ squish.ts               # 果肉局部网格变形 + 弹簧回弹 + 水珠粒子
│  ├─ audio.ts                # 纯 Web Audio 合成：脆裂 / 捏 / 回弹 / pop
│  ├─ handTracking.ts         # MediaPipe HandLandmarker + 摄像头 + 捏合判定
│  └─ style.css               # 视觉系统与响应式布局
├─ docs/                      # README 预览图
└─ tools/
   ├─ optimize-model.sh       # 可复现的模型优化脚本
   └─ fetch-mediapipe-assets.sh  # 重新下载本地 MediaPipe 模型与 WASM
```

## 两层模型说明

原始 `荔枝.glb` 是一个 **单层** 的摄影测量网格，并没有预设 `Shell` / `Flesh` 节点。因此在 `litchi.ts` 中：

- `Litchi/Shell/Shell_Surface`：直接使用 GLB 的荔枝表面，作为外层脆壳。
- `Litchi/Flesh`：根据外壳包围盒程序化生成的内层果肉（Icosahedron + 低频噪声 + 顶点色斑驳）。
- `Litchi/Seed`：果肉内部很小的籽，掰开后才会显示，透过果肉隐约可见。

两者都是独立 Mesh，可分别控制材质与显隐，满足「独立 mesh / 独立节点命名」的要求。

### 原始模型 → Web 资源

| | 原始文件 | 项目内 |
| --- | --- | --- |
| 体积 | 65 MB | 1.6 MB |
| 顶点 / 三角面 | 294,708 / 499,970 | 90,223 / 109,992 |
| 贴图 | 两张 8192² PNG | 两张 2048² WebP |
| 压缩 | — | gltf-transform + meshopt |

复现优化：

```bash
./tools/optimize-model.sh "/path/to/荔枝.glb"
```

MediaPipe 的本地资源（手势 task 模型 + 匹配的 WASM）可以用 `./tools/fetch-mediapipe-assets.sh` 重新生成；项目里已经包含，无需重复执行。

除法线/UV 之外，原网格里还有 **543 个跨越上下极点的内部构造三角形**（边长接近 2.0）。它们在完整外壳上看不见，但一旦切成碎片飞出来就会变成细长的「面条」。`fracture.ts` 在预切时会忽略最长边大于 `MAX_EDGE = 0.3` 的三角形，从而避开这些内部面。

## 参数速查

| 想调什么 | 位置 | 当前值 / 说明 |
| --- | --- | --- |
| 外壳透明度 | `src/litchi.ts` `SHELL_OPACITY` | `0.8`（需求区间 0.6–0.8） |
| 外壳高光 | `shellMaterial` | `roughness 0.55`、`metalness 0.02`、`clearcoat 0.24` |
| 果肉透光 | `createFleshMaterial()` | `transmission 0.26`、`thickness 0.9`、`attenuationDistance 0.4` |
| 果肉细分数 | `createFleshGeometry()` | `IcosahedronGeometry(1, 28)` → 8,412 顶点 |
| 碎片数量 | `src/fracture.ts` `FRAGMENT_COUNT` | `14`（需求 8–16） |
| 碎片淡出 | `FractureSystem.update()` | 0.28s 开始，1.12s 结束（约 0.84s） |
| 重力 / 阻尼 | `FractureSystem.update()` | `-4.6 m/s²`、`exp(-1.15·dt)` |
| 抓取半径 | `src/squish.ts` `GRAB_RADIUS` | `0.72`（模型归一化高度 2.4） |
| 最大拖拽 | `src/squish.ts` `MAX_DRAG` | `0.72` |
| 按下凹陷 | `src/squish.ts` `PRESS_DEPTH` | `0.085` |
| 弹簧刚度 | `SquishSystem.update()` | 抓取 `118` / 松手 `44` |
| 弹簧阻尼 | `SquishSystem.update()` | 抓取 `0.84` / 松手 `0.895`（按 60fps 折算） |
| 捏合阈值 | `src/handTracking.ts` | 闭合 `< 0.32`，张开 `> 0.46`（手掌长度归一化） |
| 环境光强度 | `src/scene.ts` `scene.environmentIntensity` | `0.22`（过高会把果肉打亮） |
| 阴影 | `src/scene.ts` | `PCFShadowMap + radius 7`，2048 阴影图 |

所有阈值都在对应模块顶部的常量或注释里，改完刷新即可。

## 实现细节

### 碎裂

`FractureSystem.prepare()` 在加载完成后做一次预计算：

1. 用「最远点采样」在网格表面找 14 个种子点。
2. 把每个三角形的重心分配给最近的种子 → 14 个互不重叠的表面块。
3. 每个块生成自己的 BufferGeometry（positions / normals / uv 全部复制），以块重心为原点，方便自转。
4. 点击时外壳隐藏，碎片沿「径向 + 随机」方向弹出；每帧施加重力与指数阻尼，0.28s 后开始淡出，1.12s 后从场景隐藏。

没有引入物理引擎；全部是 `requestAnimationFrame` 驱动的手写积分。

### 果肉弹簧

`SquishSystem` 为每个顶点保存：

```text
rest position   原始位置，用于回弹
displacement    当前偏移
velocity        速度
```

拖拽时，用射线检测确定果肉表面抓取点，并在「面向相机的平面」上求鼠标/手势交点。距离抓取点越近，权重越大（高斯 × smoothstep 截断）：

```text
w = exp(-d² / σ²) · (1 - smoothstep(0.78r, r, d))
target = dragVector · w · 1.08 - normal · pressDepth · w
```

每帧积分：

```text
velocity += (target - displacement) * stiffness * dt
velocity *= damping
displacement += velocity * dt
```

松手时 target 归零，刚度降低、阻尼略增，产生一点过冲的「Q 弹」手感。法线每帧重算，保证高光跟着形变走。

### 脆壳揉捏

脆壳仍使用原始 GLB 网格，不在 CPU 上修改 11 万级三角面。`shellSquish.ts` 在 `MeshPhysicalMaterial` 编译阶段注入一小段顶点着色器：

```text
dent     = exp(-distance(position, touch)² · 12)
shoulder = exp(-((distance - 0.44) · 7.5)²)
position += pushDirection · dent · pressure · 0.29
position.xz *= 1 + pressure · shoulder · 0.042
position.y  *= 1 - pressure · 0.038
```

按下时压力按弹簧逼近目标值，移动指针会更新着色器里的接触点，所以凹陷会跟着手指走。碎片在着色器安装前已经复制材质，因此飞散后的脆壳不会继承这层形变。松手后约 72ms 才触发碎裂，让「回弹 → 咔嚓」的节奏可被看见和听见。

### 音效

`audio.ts` 不加载任何音频文件：

- **脆裂**：白噪声 + 1ms attack / 140ms 指数衰减 + 1250Hz 高通；叠加三层不同频段和一条 138→54Hz 的短促 sine「闷响」。
- **捏**：低通噪声 + 196→128Hz 的 sine。
- **回弹**：330→176Hz 的短促 sine。
- 首次指针 / 键盘交互时 `AudioContext.resume()`；静音通过 master gain 平滑过渡。

### 摄像头手势

- 使用 `@mediapipe/tasks-vision` 的 `HandLandmarker`，`runningMode: 'VIDEO'`，最多 1 只手。
- 捏合判定：`distance(拇指尖 4, 食指尖 8) / distance(手腕 0, 中指根 9)`，加 0.32 / 0.46 的滞回，避免边缘抖动。
- 光标位置取拇指 + 食指中点，水平镜像（1 − x）后映射到 NDC。
- 只在一帧内消费 `justPinched` / `justReleased` 边沿事件，摄像头 30fps、渲染 60fps 不会重复触发。
- 摄像头画面由 Canvas 自绘（镜像 + 骨架 + 捏合提示），不额外依赖 DOM 覆盖层。
- 模型和 WASM 全部走本地 `public/`，不向第三方上传画面，也不依赖 CDN。

### 降级

- 无 WebGL2 / 创建上下文失败 → 显示全屏错误说明。
- 摄像头权限拒绝 / 无设备 / 被占用 / 非安全上下文 → Toast 提示，鼠标与触控继续可用。
- GLB 加载失败 → 用程序化生成的红色带刺椭球兜底，所有交互仍然可用。
- 首次开摄像头需要加载约 22MB 本地资源（WASM + task 模型），面板会显示「加载手势模型…」；加载完成后再次开关摄像头会复用已加载的模型。

## 摄像头与隐私

- 首次点击「摄像头」按钮时请求权限；如果浏览器已经记住允许，页面加载后会自动开启，也可以访问 `?camera=1` 强制在加载时请求。
- 视频帧只在浏览器本地交给 MediaPipe 推理，不上传服务器。
- 关闭摄像头时停止所有 `MediaStreamTrack`，清空画面与光标。
- 摄像头小窗底部会显示「LOCAL」标记。

## 浏览器与性能

- 推荐：Chrome / Edge 最新版、Safari 17+、Firefox 最新版。
- 需要 WebGL2；`MeshPhysicalMaterial.transmission` 在低端 GPU 上开销较高，移动端会自动把 DPR 限制在 1.75、阴影图降到 1024。
- 外壳 110k 三角面、果肉 8.4k 顶点；点击前只渲染外壳，掰开后外壳隐藏、只渲染碎片 + 果肉。
- 首次页面加载 JS/CSS + 1.6MB GLB + 约 0.5MB 背景图；MediaPipe 相关资源在开启摄像头时才动态加载（`handTracking` 是独立 chunk）。背景使用合成图层和轻微视差，不参与每帧 WebGL 绘制。

## 部署

```bash
pnpm build
```

生产构建使用相对路径（`base: './'`），因此 `dist/` 既可以直接放在任意静态服务器根目录，也可以部署到 GitHub Pages 的 `/YX-2612/` 子路径。手势功能要求 HTTPS；GitHub Pages 默认满足。

### GitHub Pages

仓库已包含 [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)：

1. 推送到 `main` 后自动执行 `pnpm build`；
2. 上传 `dist/` 并部署到 GitHub Pages；
3. 也可以在 Actions 页面手动触发 `workflow_dispatch`。

首次使用时，在仓库 **Settings → Pages → Build and deployment** 把 Source 设为 **GitHub Actions**。部署完成后地址是：

<https://liguanglin622.github.io/YX-2612/>

摄像头权限由访问者自己的浏览器授予；没有摄像头或拒绝权限时仍可用鼠标/触控玩。

## 常见问题

**摄像头按钮没反应 / 报错？**
确认页面是 `http://localhost` 或 HTTPS；确认浏览器已授权摄像头；关闭占用摄像头的会议软件。首次加载手势模型约 22MB，需要等几秒。

**模型 404？**
请通过 `pnpm dev` / `pnpm preview` 访问，而不是直接双击 `index.html`。模型在 `public/models/litchi.glb`。

**换一个荔枝模型？**
替换 `public/models/litchi.glb`，保持单 mesh、带 UV。`loadLitchi()` 会自动归一化到 2.4 高度并按包围盒生成果肉。若新模型的三角面明显偏大，调整 `fracture.ts` 的 `MAX_EDGE`。

**想更「脆」或更「Q」？**
调 `fracture.ts` 的 `FRAGMENT_COUNT` / 重力 / 淡出时间；调 `squish.ts` 的 `GRAB_RADIUS`、`MAX_DRAG`、`PRESS_DEPTH`，以及 `update()` 里的 stiffness / damping。

## 素材与致谢

- 模型：V2Fun 生成的 `荔枝.glb`，本项目为其做了网格简化、纹理压缩与内部构造面清理。
- [Three.js](https://threejs.org/) — MIT
- [MediaPipe Tasks Vision](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker) — Apache-2.0
- 字体：系统字体（Songti SC / PingFang SC / Avenir Next 等），无外部字体请求。
- 所有音效均为实时合成，无音频素材。
