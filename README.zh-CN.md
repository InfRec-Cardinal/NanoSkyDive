# NanoSkyDive

**Cardinal AI Lab** · [English](README.md) · [REA 原框架说明](REA.zh-CN.md) · [原生模型](native/README.md)

NanoSkyDive 完整继承 [REA](https://github.com/InfRec-Cardinal/REA) 的调度、控制器、路由记忆、评测和机器人接口，默认从计算机操作（CUA）进入。快控制器执行时，语音和画面持续送入，慢脑可以同时规划。用户改口后，执行器会拦下还没提交的旧动作。

**AUA（Anything Using Agent）** 把操作电脑和使用机器人放进同一个控制循环。浏览器、桌面、机器人都提供观察、可用动作和执行回执。机器人有两种接入方式。RUA 直接调用驱动，CUA 则观察机器人控制台，通过点击按钮操作机器人。后者的演示中，智能体只看到页面，控制台负责把点击转换成机械臂命令。

[动态 S0](docs/heuristics.md) · [跑分对比](#浏览器基准测试) · [在线体验](https://infrec-cardinal.github.io/NanoSkyDive/?lang=zh) · [魔搭创空间](https://modelscope.cn/studios/InfRec-Cardinal/NanoSkyDive) · [魔搭模型](https://modelscope.cn/models/InfRec-Cardinal/NanoSkyDive) · [Hugging Face](https://huggingface.co/InfRec-Cardinal/NanoSkyDive) · [发布版本](https://github.com/InfRec-Cardinal/NanoSkyDive/releases/latest)

## System 2 动态生成和回收启发式 System 0

机械臂抓住货箱后，下一步就该从取货切换到搬运。AUA 允许慢脑在后台改写控制规则。只要当前状态符合规则，快控制器就能连续行动，省去逐步调用模型的等待。

| 层次 | 搬运过程中做什么 |
| --- | --- |
| **System 2 · 规划** | 根据画面和执行回执，先创建「靠近、抓取」，再撤下这两条规则，换成「搬运、释放」，最后创建「验收」。 |
| **System 1 · 选择** | 每一步都按当前状态筛选规则，优先执行匹配且优先级最高的 S0。没有规则命中时，交回原路由器，也可由 RedB 选择模型后端。 |
| **System 0 · 执行** | 在最新画面上重新定位按钮，或直接发送一条机器人指令。动作完成后读取新状态。 |

```sh
npm run demo:heuristics
```

完成[本地安装](#本地运行)后，运行[双路径演示](examples/nanoskydive/heuristics.mjs)。第一次通过 Chromium 点击控制台，第二次直接控制模拟机械臂。两次都将货箱送到 C 并确认夹爪松开，每次创建并回收 5 个 S0，实际提交 4 次输入。演示用本地规划器模拟 60 毫秒的思考延迟，无需 API 密钥或实体机器人。

**模型与规则接力实测**。在 Chromium 色块页，原生音视频模型根据语音完成首击。按钮换位后，本地 S2 根据焦点生成规则，S1 选择临时 S0 点击另一个按钮。6 种合成声线、2 种颜色共 **12/12 轮通过，24 次点击正确**。另用 Qwen3-VL-2B 做 S2，在两次独立的按钮换位测试中均生成了有效规则。这两项只验证受控页面上的接力与定位。

[复现两项测试](docs/heuristics.md#model-checks) · [编写启发式控制器](docs/heuristics.md) · [接入模型规划器](docs/heuristics.md#chat-planner) · [生命周期测试](test/aua-heuristics.test.mjs)

## 浏览器基准测试

[交互报告](https://infrec-cardinal.github.io/NanoSkyDive/comparison.html) · [完整结果与方法](docs/comparison.md) · [逐局数据](eval/compare/data/) · [复现脚本](eval/compare/)

三套运行时在 Apple M4 上共用 Qwen3-VL-2B-Instruct（MLX 4-bit）和浏览器驱动，分别跑了 MiniWoB++ 的 7 道题，每题 3 个种子。三家都通过了 **21 局中的 16 局**，通过的样例完全相同。这是本地对比，未启用动态 S0、RedB 路由或 S2 规划，也未提交官方榜单。

| 共享视觉模型 | MiniSkydive | FlashCUA | NanoSkyDive |
| --- | ---: | ---: | ---: |
| 通过局数 | 16/21 | 16/21 | 16/21 |
| 平均奖励 | 0.46370 | 0.46374 | 0.46379 |
| 全部点击 P50 | 793.79 ms | 781.39 ms | 771.34 ms |
| 全部点击 P95 | 947.03 ms | 875.25 ms | 814.79 ms |
| 仅成功局点击 P50 | 771.14 ms | 779.82 ms | 776.15 ms |
| 平均每局耗时 | 2.205 s | 2.188 s | 2.194 s |

延迟从开始截图算到浏览器返回输入回执。把失败局的重试计入后，延迟排序会变化。只看成功局，三家中位数相差不到 9 毫秒。

换成针对任务编写的像素识别规则后，三家在上述 7 道题的新一组种子上都通过了全部 21 局。下表列出同一组规则测试中的追踪任务和两项 Skydive-Arena 专项。追踪任务跑了 3 个种子，选杯和拟音各用官方种子跑了一轮完整阶梯。

| 共享像素规则 | MiniSkydive | FlashCUA | NanoSkyDive |
| --- | ---: | ---: | ---: |
| Chase Circle 追踪命中时间占比 | 98.32% | 99.39% | 99.42% |
| Chase Circle 每秒移动次数 | 4.17 | 12.41 | 6.22 |
| Chase Circle 移动延迟 P50 | 41.25 ms | 32.87 ms | 32.94 ms |
| A1 选杯（满分 1000） | 905 | 905 | 905 |
| B3 拟音（满分 1000） | 901 | 911 | 921 |

上表保留 NanoSkyDive 默认的采集方式。在[独立配对复测](docs/comparison.md#pushed-frames)中，画面源每 80 毫秒推送一帧。每帧带上采集前最后一次已执行动作的编号后，NanoSkyDive 每秒移动次数从 **6.21 提高到 12.42**。

用 `npm run bench:cua` 复测[执行延迟](docs/performance.md)，或运行 `npm run demo -- --profile` 查看每一步的路由、决策和输入耗时。纯标签命令和脚本机械臂控制台只读页面状态。视觉模型、RedB、原生策略和规划器仍然接收截图。

## 用 RedB 做 S1 路由

从 `v0.6.0` 起，可以用本地 [RedB](https://modelscope.cn/models/InfRec-Cardinal/RedB-v0.1-2B) 根据任务、截图和执行反馈给候选模型打分。首次选定 S0 后，默认每隔八步在后台检查输入变化，相同的请求可以复用评分。改口会让旧结果失效。它只在配置的模型后端中选择，按钮脚本和机械臂等专用控制器仍走各自的路由。

[安装与接口说明](docs/redb.md) · [Hugging Face 权重](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B) · [模型独立许可](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B/blob/main/LICENSE)

安装浏览器依赖和模型后，运行 `npm run demo:redb` 即可用真实路由权重、脚本控制器和本地 Chromium 验证派发。要接入真实后端，设置 `REA_BASE_URL`、`REA_API_KEY` 和 `REDB_PYTHON`，再传入两个已部署的模型。

```sh
node scripts/nanoskydive.mjs --redb "$REDB_ROOT" \
  --model "gpt-6.1-sol=$SOL_DEPLOYMENT,qwen/qwen3.8-omni-flash=$QWEN_DEPLOYMENT" \
  --url "$PAGE_URL" --goal "Focus the search field" --headed
```

## 本地运行

需要 Node.js 22.19 及以上版本。前两个演示只访问本地 Chromium 页面，无需密钥、麦克风或实体设备。

```sh
git clone https://github.com/InfRec-Cardinal/NanoSkyDive.git
cd NanoSkyDive
npm install --no-package-lock
npx playwright install chromium --no-shell
npm run demo
npm run demo:arm
npm start -- --arm
```

最后一条命令打开模拟机械臂控制台。在终端输入 `移动到 C`，再输入 `移动到 B`。也可以发 `A > Grip > B > Release` 逐个点击。输入 `stop` 停手，`quit` 退出。

| 入口 | 用法 |
| --- | --- |
| [浏览器](docs/cua-browser.md) | 默认用 Playwright 连续截图，读取可见控件，操作鼠标、键盘和滚轮。 |
| [系统桌面](docs/cua-desktop.md) | 显式加 `--desktop` 才会操作真实主屏幕，需系统屏幕录制和输入权限。 |
| [流式语音](docs/cua-voice.md) | `--mic` 接麦克风，`--wav FILE` 回放音频。本地 Whisper 检测到新一轮发声就中断旧任务，`--partial` 允许按半句转写行动。 |
| [原生策略](native/README.md) | `--native` 把原始音频、连续画面和上一条已提交动作直接送入同一个模型，无须转写。 |
| [AUA 接口与验证](docs/aua.md) | 替换目标，配置 S0 快控制器、S1 路由和 S2 后台顾问。 |
| [REA 和 RUA](REA.zh-CN.md) | 保留原框架导出、评测、G1 服务和机器人适配器。使用 `npm run demo:rea`、`npm run start:rea` 或 `npm run rea -- list`。 |

## 接入视觉模型

默认控制器识别准确的可见控件名称、`type TEXT`、`press KEY` 和演示机械臂指令。开放式任务可配置 `REA_BASE_URL`，接入支持图片和 JSON 模式的 OpenAI 兼容流式聊天接口。按需设置 `REA_API_KEY`。截图、页面文字和近期动作会发送到所选推理服务。可用 `--planner` 单独指定慢脑，省略时快慢两路并发调用同一模型。

```sh
node scripts/nanoskydive.mjs --url "$PAGE_URL" --goal "找到搜索框" --model "$VISION_MODEL" --planner "$PLANNER_MODEL" --headed
node scripts/nanoskydive.mjs --help
```

## 验证七项全双工能力

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-pi05.txt -r native/requirements.txt
npm run test:aua
npm run test:all
python -m unittest discover -s native -v
npm run test:duplex
```

最后一项在 macOS 用 `say` 生成六条口令。其他平台可执行 `npm run test:duplex -- /path/to/sequence.wav`，使用 16 kHz 单声道 PCM16 录音，依次读 **blue、red、red、blue、red、blue**，词间留 400 毫秒停顿。测试在鼠标提交前切换目标，让 S2 保持未返回状态，连续送入音频和屏幕帧。页面每次点击后都换位，最终按浏览器收到的点击序列验收。[逐项验证说明](docs/aua.md#evidence)

随附的 22,578 参数循环网络只训练了两种英文颜色口令、四个点击位置和等待动作。合成语音实验不能证明它已能理解通用桌面任务。通用任务走独立的语音和视觉模型。已经提交的输入无法撤回。系统桌面和实体机器人还需要在目标设备上验证。

[MIT 许可证](LICENSE) · [第三方说明](NOTICE.md) · [测试指南](docs/testing.md)
