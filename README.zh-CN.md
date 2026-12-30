# NanoSkyDive

**Cardinal AI Lab** · [English](README.md) · [REA 原框架说明](REA.zh-CN.md) · [原生模型](native/README.md)

NanoSkyDive 完整继承 [REA](https://github.com/InfRec-Cardinal/REA) 的调度、控制器、路由记忆、评测和机器人接口，默认从计算机操作（CUA）进入。快控制器执行时，语音和画面持续送入，慢脑可以同时规划。用户改口后，执行器会拦下还没提交的旧动作。

**AUA（Anything Using Agent）** 把操作电脑和使用机器人放进同一个控制循环。浏览器、桌面、机器人都提供观察、可用动作和执行回执。机器人有两种接入方式。RUA 直接调用驱动，CUA 则观察机器人控制台，通过点击按钮操作机器人。后者的演示中，智能体只看到页面，控制台负责把点击转换成机械臂命令。

[在线体验](https://infrec-cardinal.github.io/NanoSkyDive/?lang=zh) · [魔搭创空间](https://modelscope.cn/studios/InfRec-Cardinal/NanoSkyDive) · [魔搭模型](https://modelscope.cn/models/InfRec-Cardinal/NanoSkyDive) · [Hugging Face](https://huggingface.co/InfRec-Cardinal/NanoSkyDive) · [发布版本](https://github.com/InfRec-Cardinal/NanoSkyDive/releases/latest)

[![在机械臂搬运途中改令或停止，点击体验](docs/arm-zh.png)](https://infrec-cardinal.github.io/NanoSkyDive/?lang=zh)

用 `npm run bench:cua` 复测[执行延迟](docs/performance.md)，或运行 `npm run demo -- --profile` 查看每一步的路由、决策和输入耗时。纯标签命令和脚本机械臂控制台只读页面状态。视觉模型、RedBird、原生策略和规划器仍然接收截图。

[MiniSkydive、FlashCUA、NanoSkyDive 横向实测](https://infrec-cardinal.github.io/NanoSkyDive/comparison.html)涵盖同一视觉模型下的任务得分、截图到点击的延迟和持续追踪效率。附[逐局数据和复现脚本](docs/comparison.md)。

## 用 RedBird 做 S1 路由

从 `v0.6.0` 起，可以用本地 [RedBird](https://modelscope.cn/models/InfRec-Cardinal/RedB-v0.1-2B) 根据任务、截图和执行反馈给候选模型打分。首次选定 S0 后，默认每隔八步在后台检查输入变化，相同的请求可以复用评分。改口会让旧结果失效。它只在配置的模型后端中选择，按钮脚本和机械臂等专用控制器仍走各自的路由。

[安装与接口说明](docs/redbird.md) · [Hugging Face 权重](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B) · [模型独立许可](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B/blob/main/LICENSE)

安装浏览器依赖和模型后，运行 `npm run demo:redbird` 即可用真实路由权重、脚本控制器和本地 Chromium 验证派发。要接入真实后端，设置 `REA_BASE_URL`、`REA_API_KEY` 和 `REDBIRD_PYTHON`，再传入两个已部署的模型。

```sh
node scripts/nanoskydive.mjs --redbird "$REDBIRD_ROOT" \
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
