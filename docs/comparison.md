# MiniSkydive, FlashCUA and NanoSkyDive in the same browser tasks

**30 December 2026 · Local study on Apple M4** · [中文交互报告](https://infrec-cardinal.github.io/NanoSkyDive/comparison.html) · [Run the tests](../eval/compare/) · [Episode and action data](../eval/compare/data/)

三套运行时使用同一款视觉模型，均通过 MiniWoB++ 子集的 16/21 局，成功和失败的题目及种子一致。把所有点击合并时，NanoSkyDive 延迟中位数最低。只看成功局时，MiniSkydive 略低。样本量很小，三方的模型推理时间都接近 750 毫秒。持续追踪测试中，FlashCUA 的操作频率最高。下文单列 NanoSkyDive 推送帧优化的配对复测。

All three runtimes solved the same 16 of 21 cases with a shared vision model. The ordering of click latency changes when we exclude failed episodes. There is no clear overall winner here. These are controlled local measurements with common inputs, a shared controller and a shared browser driver. They do not measure the full agents with their usual models, capture stacks, networks, speech or long-horizon planning.

## Same vision model

We ran seven [MiniWoB++](https://github.com/Farama-Foundation/miniwob-plusplus) tasks on three fresh seeds each. The model was [Qwen3-VL-2B-Instruct, 4-bit MLX](https://huggingface.co/mlx-community/Qwen3-VL-2B-Instruct-4bit). Every request used the public instruction and the current 160 × 210 task area resized to 320 × 420. The policy has no action history. We warmed the model on a blank screen and ran the 63 episodes sequentially, rotating runtime order by seed. Loading time is excluded. Seeds are the strings 11, 12 and 13.

| Runtime | Success | Mean native reward | Mean episode | Clicks | Capture to click p50 / p95 | Inference p50 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| MiniSkydive | 16/21 | 0.46370 | 2.205 s | 50 | 793.79 / 947.03 ms | 750.49 ms |
| FlashCUA | 16/21 | 0.46374 | 2.188 s | 56 | 781.39 / 875.25 ms | 750.17 ms |
| NanoSkyDive | 16/21 | 0.46379 | 2.194 s | 54 | 771.34 / 814.79 ms | 743.53 ms |

The success rate is 76.2% for each. A successful raw reward is +1 and a failure here is −1. The native reward additionally reflects the task's time penalty. A reward of 0.464 therefore does not mean a 46.4% pass rate.

| Task | Success for each runtime | Observed failure |
| --- | ---: | --- |
| click-test, focus-text, focus-text-2, click-dialog | 3/3 each | None |
| click-test-2 | 2/3 | Seed 13 timed out |
| click-test-transfer | 2/3 | Seed 12 timed out |
| click-button-sequence | 0/3 | The policy repeated the same target on 11 and 12. Seed 13 timed out. |

All 16 successful trials per runtime used one click. Restricting the comparison to those matched successes gives a useful check against repeated clicks in failed episodes.

| Runtime | Successful click p50 / p95 | Successful click p50 excluding inference |
| --- | ---: | ---: |
| MiniSkydive | 771.14 / 848.31 ms | 40.60 ms |
| FlashCUA | 779.82 / 820.47 ms | 48.19 ms |
| NanoSkyDive | 776.15 / 819.96 ms | 39.24 ms |

The last column subtracts the visual worker time separately from each click before computing the median. It includes JPEG capture, process communication, runtime scheduling and browser input. The largest difference between successful medians is under 9 ms. These data do not establish a statistically reliable speed advantage.

[All 63 episodes](../eval/compare/data/vlm.csv) · [Individual input timestamps](../eval/compare/data/vlm-actions.csv)

## Lightweight pixel policies

A second test uses task-specific image processing to expose scheduling and input overhead. Each controller receives the task name, goal, action count and pixels. We adjusted the Simon Says brightness threshold in calibration, then reran the entire 90-episode set with one fixed policy. These seeds include calibration cases. The results describe runtime behavior on these fixtures. They cannot establish general GUI reasoning ability.

| Runtime | Seven registered tasks | Mean native reward | Mean episode | Click p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| MiniSkydive | 21/21 | 0.99152 | 88.90 ms | 46.72 / 56.34 ms |
| FlashCUA | 21/21 | 0.99221 | 87.95 ms | 58.05 / 82.20 ms |
| NanoSkyDive | 21/21 | 0.99135 | 88.52 ms | 56.04 / 86.31 ms |

Three additional HTML tasks ship in the upstream MiniWoB++ tree outside the Gymnasium registration list. All three runtimes scored 1.0 on every button-delay and simon-says run. Chase-circle measures time on target over around ten seconds. Its native score is continuous.

| Runtime | Chase score | Delivered moves | Moves/s | Move p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| MiniSkydive | 0.98323 | 124 | 4.17 | 41.25 / 64.51 ms |
| FlashCUA | 0.99390 | 369 | 12.41 | 32.87 / 51.09 ms |
| NanoSkyDive | 0.99420 | 185 | 6.22 | 32.94 / 51.85 ms |

FlashCUA acted on almost every 80 ms frame. NanoSkyDive's default barrier skipped roughly every other frame, while MiniSkydive's 180 ms settling delay further limited its cadence. The difference of 0.00030 between the two highest scores is too small to support a tracking accuracy claim. All three actors ran concurrently in separate browsers, using seeds 0, 1 and 2. Host contention can affect timings.

[All 90 episodes](../eval/compare/data/pixels.csv) · [Individual input timestamps](../eval/compare/data/pixel-actions.csv)

## Pushed frames

A frame subscription can start listening before an input finishes and still deliver pixels captured after it. The original barrier discards that sample. A driver that knows which input was applied at exposure can now send [matching IDs](aua.md#frame-scheduling). The reader accepts that frame. Drivers without this information keep the original behavior.

We ran a separate pair of Nano instances side by side on each chase seed. Both used the same 80 ms source. Only one enabled the ID handoff.

| NanoSkyDive mode | Moves in three trials | Moves/s | Move p50 / p95 | Chase score |
| --- | ---: | ---: | ---: | ---: |
| [Original barrier](../eval/compare/data/feedback-0.csv) | 185 | 6.21 | 31.96 / 51.80 ms | 0.99300 |
| [Tagged frames](../eval/compare/data/feedback-1.csv) | 370 | 12.42 | 31.75 / 50.44 ms | 0.99537 |

This doubled delivered movements in this push-stream experiment. It did not halve individual action latency. It does not imply that the standard screenshot driver or model inference runs twice as fast. The primary three-way results above use the original barrier.

## Skydive-Arena

We ran two of the 13 [Skydive-Arena](https://github.com/MiG-NJU/MiniSkydive/tree/main/skydive-arena) tasks with the same task-specific pixel controllers in all three runtimes. Each row is a single official-seed run, English agent mode, default ladder. We use the local scorer. These scores should not be compared with a general model's official results. Cups reads visible swaps and clicks on the pick cue without intentionally tracking with the mouse. Foley uses visual cues and clicks the visible sound pads. It receives no audio.

| Runtime | A1 Cups score | Correct | Median pick time | Capture to click p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| MiniSkydive | 905/1000 | 10/10 | 205.5 ms | 39.42 / 84.51 ms |
| FlashCUA | 905/1000 | 10/10 | 187 ms | 31.86 / 45.18 ms |
| NanoSkyDive | 905/1000 | 10/10 | 177 ms | 26.86 / 36.92 ms |

A1 runs ten rounds on the official v1 seed. Pick time is the game's own cue-to-answer metric. Capture latency starts later on the frame that triggered the decision. MiniSkydive made 2,020 controller calls on 1,275 distinct frames, FlashCUA made 1,302 on 1,302, and NanoSkyDive made 1,286 on 1,286. Reusing a frame can increase the number of policy calls without delivering more clicks.

| Runtime | B3 Foley score | Hits | Extra presses | L1 → L5 | Capture to click p50 / p95 |
| --- | ---: | ---: | ---: | --- | ---: |
| MiniSkydive | 901/1000 | 53/54 | 7 | 991, 772, 844, 998, 899 | 41.18 / 103.40 ms |
| FlashCUA | 911/1000 | 52/54 | 5 | 996, 747, 951, 960, 902 | 40.62 / 67.05 ms |
| NanoSkyDive | 921/1000 | 53/54 | 6 | 994, 848, 902, 958, 903 | 32.58 / 76.37 ms |

All five Advanced levels passed for all three players on the live-01 seed. The page scores timing accuracy and extra presses as well as hits. The scorer's extra-press count can differ from browser receipts minus hits because the game decides which presses enter scoring. One ladder each is insufficient evidence of a repeatable lead.

[All six Arena runs](../eval/compare/data/arena.csv) · [Individual input timestamps](../eval/compare/data/arena-actions.csv)

## What was measured

The same Node referee sends a 1280 × 800 JPEG at quality 80 every 80 ms, then executes inputs through Playwright in a local offline page. No worker receives DOM nodes, answer keys, task seeds, score events or application state. The referee uses the public task API to start and collect rewards, and the Arena result download to collect scores. It does not change task clocks or scoring. Browser startup is excluded. Episode time starts at the first capture loop and includes the final reward polling delay of up to approximately 12 ms on MiniWoB++.

Latency starts at capture of the source frame and ends when the corresponding browser input promise resolves. The screen may update later. Percentiles pool delivered actions with nearest-rank selection. Waits and responses still in flight at the deadline have no click latency. All failed trials remain in scores and elapsed times. A repeated decision on the same frame counts again. Mini can re-read a frame after a 50 ms wait. FlashCUA prefix cache requests do not consume policy actions.

- [MiniSkydive](https://github.com/MiG-NJU/MiniSkydive/blob/main/src/skydive_agent/agent/runtime.py#L479-L531) runs SkyDiveRuntime with its frame memory, action parser and post-action scheduling. The shared backend handles fast actions and the reflector continues until task termination.
- [FlashCUA](https://github.com/Pranjal2041/FlashCUA/blob/main/live/session.py#L362-L375) runs Session with its freshness logic, streamed RIL and ordered input queue. The adapter uses a local link, placeholder tokenization and no GPU prefill.
- [NanoSkyDive](../src/aua/session.mjs) runs createAuaSession with one S0 controller and the commit gate. The external stream paces capture. S1 RedBird ranking and S2 planning are outside this experiment.

## Why these are separate from public leaderboards

[Realtime-Bench](https://github.com/RealtimeAgents/Realtime-Bench#quickstart) tests a complete agent on 15 live tasks. Its local package needs Linux x86-64 and Apptainer 1.4. Our Apple Silicon host ran browser tasks locally. No recorded online submission was made. The [Skydive Index](https://realtimeagents.org/skydive-index/) lists FlashCUA with DeepSeek-V4.1-Flash-1214 at 46.7% Pass@1 and 0.94 s per step. [MiniSkydive's own 13-task Arena leaderboard](https://github.com/MiG-NJU/MiniSkydive/blob/main/skydive-arena/README.md) reports a 453.0/1000 mean. Those systems, policies, workloads and scoring rules differ. Neither result belongs in the tables above.
