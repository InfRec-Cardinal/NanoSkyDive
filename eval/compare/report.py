"""Build a self-contained comparison from the published CSVs."""
import csv
from math import ceil
import sys
from html import escape
from pathlib import Path
from statistics import fmean, median

AGENTS = {"mini": "MiniSkydive", "flash": "FlashCUA", "nano": "NanoSkyDive"}
EXTRA_TASKS = {"button-delay", "chase-circle", "simon-says"}


def read(folder, name):
    with (folder / f"{name}.csv").open(encoding="utf-8") as f:
        return list(csv.DictReader(f))


def by(rows, field, value):
    return [r for r in rows if r[field] == value]


def avg(rows, field):
    return fmean(float(r[field]) for r in rows)


def rate(rows):
    return 1000 * avg(rows, "actions") / avg(rows, "elapsedMs")


def first(rows):
    times = [float(r["firstReceiptMs"]) for r in rows if r["firstReceiptMs"]]
    return f"{median(times):,.1f}" if times else "—"


def name(agent):
    return f'<span class="{agent}">{AGENTS[agent]}</span>'


def table(labels, rows):
    head = "".join(f"<th>{h}</th>" for h in labels)
    body = "".join("<tr>" + "".join(f"<td>{v}</td>" for v in row) + "</tr>" for row in rows)
    return f'<div class="scroll"><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>'


def overview(rows, pixels=False):
    out = []
    for a in AGENTS:
        g = by(rows, "agent", a)
        if not g:
            continue
        tests = [r for r in g if r["task"] not in EXTRA_TASKS]
        wins = sum(float(r["raw"]) == 1 for r in tests)
        bar = f'<b>{wins}/{len(tests)}</b><div class="track"><i class="{a}" style="width:{100*wins/len(tests):.2f}%"></i></div>'
        line = [name(a), bar, f'{avg(tests,"score"):.5f}', first(tests), f'{avg(tests,"elapsedMs"):,.1f}']
        if pixels:
            chase = by(g, "task", "chase-circle")
            line += [f'{avg(chase,"raw"):.2%}', f'{rate(chase):.2f}']
        out.append(line)
    headers = ["框架", "注册任务成功" if pixels else "成功局数", "环境均分 ↑", "首动作中位 · ms", "平均每局 · ms"]
    if pixels:
        headers += ["追踪占比 ↑", "移动次数 / 秒"]
    failures = {}
    for r in rows:
        if r["task"] not in EXTRA_TASKS and float(r["raw"]) != 1:
            key = r["task"], r["seed"], float(r["score"]), r.get("timedOut")
            failures.setdefault(key, set()).add(r["agent"])
    lines = []
    for (task, seed, score, timeout), agents in failures.items():
        who = "三方" if agents == set(AGENTS) else "、".join(AGENTS[a] for a in AGENTS if a in agents)
        reason = " · 超时" if timeout == "1" else ""
        lines.append(f"{escape(task)} · 种子 {escape(seed)}　{who} {score:g} 分{reason}")
    notes = '<p class="loss"><strong>未通过的局</strong><br>' + "<br>".join(lines) + "</p>" if lines else ""
    return table(headers, out) + notes


def click_stats(rows, episodes):
    lines = []
    for a in AGENTS:
        times = sorted(float(r["receipt"]) - float(r["capture"])
                       for r in by(rows, "agent", a) if r["action"] == "click" and r["receipt"])
        if times:
            line = [name(a), len(times)]
            for p in (.50, .95):
                line.append(f"{times[ceil(p*len(times))-1]:,.2f}")
            won = {(r["task"], r["seed"]) for r in by(episodes, "agent", a) if float(r["raw"]) == 1}
            matched = sorted(float(r["receipt"]) - float(r["capture"]) for r in by(rows, "agent", a)
                             if r["action"] == "click" and (r["task"], r["seed"]) in won)
            line.append(f"{matched[ceil(.50*len(matched))-1]:,.2f}" if matched else "—")
            lines.append(line)
    return table(["框架", "点击数", "P50 · ms", "P95 · ms", "仅成功局 P50 · ms"], lines)


def detail(rows, key, heading):
    metrics = {
        "score": ("环境均分", lambda g: f'{avg(g,"score"):.4f}'),
        "raw": ("原始均分", lambda g: f'{avg(g,"raw"):.4f}'),
        "elapsed": ("平均局时 · ms", lambda g: f'{avg(g,"elapsedMs"):,.1f}'),
        "first": ("首动作中位 · ms", first),
        "actions": ("平均动作数", lambda g: f'{avg(g,"actions"):.2f}'),
    }
    tasks = list(dict.fromkeys(r["task"] for r in rows))
    buttons, panels = [], []
    for metric, (title, func) in metrics.items():
        selected = metric == "score"
        target = f"{key}-{metric}"
        buttons.append(f'<button aria-controls="{target}" aria-pressed="{str(selected).lower()}">{title}</button>')
        lines = []
        for task in tasks:
            groups = [by(by(rows, "task", task), "agent", a) for a in AGENTS]
            cells = []
            for g in groups:
                bad = metric in ("score", "raw") and any(float(r["raw"]) < 0 for r in g)
                num = func(g) if g else "—"
                cells.append(f"<mark>{num}</mark>" if bad else num)
            lines.append([escape(task), *cells])
        grid = table([title, *map(name, AGENTS)], lines)
        hidden = "" if selected else " hidden"
        panels.append(f'<div id="{target}"{hidden}>{grid}</div>')
    return f'<div class="detail"><h3>{heading}</h3><div class="tabs">{"".join(buttons)}</div>{"".join(panels)}</div>'


def arena_section(rows):
    result = ""
    for task, title in [("cups", "Cups · 杯中追踪"), ("foley", "Foley · 拟音时机")]:
        heads = ["框架", "得分 / 1000", "命中", "动作数", "动作 P50 · ms", "P95 · ms"]
        heads += ["标记数"] if task == "cups" else ["多按", "通过关数", "各关得分 L1 → L5"]
        values = []
        for r in by(rows, "task", task):
            line = [name(r["agent"]), f'{float(r["score"]):.1f}', f'{r["hits"]}/{r["targets"]}', r["actions"],
                    r["p50"] or "—", r["p95"] or "—"]
            values.append(line + ([r["flags"]] if task == "cups" else [r["extraPresses"], r["passed"], " · ".join(r[f"L{i}"] for i in range(1, 6))]))
        for a in AGENTS:
            if not by(by(rows,"task",task), "agent", a):
                values.append([name(a), "缺少结果", *(["—"] * (len(heads) - 2))])
        result += f"<h3>{title}</h3>" + table(heads, values)
    return result


def feedback(before, after):
    lines = []
    for g, label in [(before, "关闭编号"), (after, "开启编号")]:
        lines.append([label, len(g), sum(int(r["actions"]) for r in g), f"{rate(g):.2f}",
                      f'{avg(g,"raw"):.2%}', first(g)])
    grid = table(["NanoSkyDive", "局数", "移动总数", "移动次数 / 秒", "追踪占比", "首动作中位 · ms"], lines)
    change = 100 * (avg(after, "raw") - avg(before, "raw"))
    return f'{grid}<p>开启编号后，每秒移动次数为关闭时的 <strong>{rate(after)/rate(before):.2f} 倍</strong>，追踪占比变化 <strong>{change:+.2f} 个百分点</strong>。此结果只覆盖这组连续移动任务。</p>'


def render(folder):
    vlm, px, clicks, arena = [read(folder, x) for x in ("vlm", "pixels", "vlm-actions", "arena")]
    ab = [read(folder, x) for x in ("feedback-0", "feedback-1") if (folder / f"{x}.csv").exists()]
    def seeds(rows):
        return "、".join(sorted({escape(r["seed"]) for r in rows}))

    outcomes = [by(vlm, "agent", a) for a in AGENTS]
    counts = {(sum(float(r["raw"]) == 1 for r in g), len(g)) for g in outcomes}
    headline = ""
    if len(counts) == 1:
        passed, total = counts.pop()
        headline = (f'<div class="lead"><b>{passed} / {total}</b><span>三方在共享模型下的成功局数相同。'
                    '本次小样本只能比较指定任务的得分和时延。</span></div>')
    return f"""<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>三种实时电脑操作框架实测 · Cardinal AI Lab</title><style>{STYLE}</style>
<header><div class="brand"><strong>Cardinal AI Lab</strong><span>本地实验　/　非官方排名</span></div>
<h1>实时电脑操作框架实测</h1>
<p>MiniSkydive　·　FlashCUA　·　NanoSkyDive</p>
<nav><a href="#vlm">共享模型</a><a href="#pixels">像素策略</a><a href="#arena">实时专项</a><a href="#feedback">反馈优化</a></nav></header>
<main><section id="vlm"><small>01　/　MiniWoB++ · {len(vlm)} 局</small>
<h2>同一视觉模型，七项网页任务</h2>
{headline}
<p>三套运行时轮流使用同一个预热后的 <strong>MLX Qwen3-VL-2B-Instruct 4-bit</strong>。模型只读取当前任务区截图和指令，不保留动作历史，选择点击或等待。未使用像素规则兜底。种子为 {seeds(vlm)}。</p>
{overview(vlm)}
<p class="note">环境均分保留失败罚分和题目规定的时间折扣。成功局要求原始奖励为 1。首动作时间从开始采集画面算到首次输入获浏览器回执，仅统计有回执的局。平均局时包含失败局。</p>
<h3>每次点击的响应时间</h3>
{click_stats(clicks, vlm)}
<p class="note">前两列分位数包括失败局中的多次尝试，末列只取成功局。时延从对应截图开始至浏览器回执，含模型推理。按从小到大的第 ⌈p × 样本数⌉ 个观测值计算，未把每局的分位数取平均。</p>
{detail(vlm, "v", "按任务查看模型表现")}
<p class="note">浅红底表示该项至少一局原始奖励为负。小样本中的微小时间差可能来自系统调度。</p></section>
<section id="pixels"><small>02　/　MiniWoB++ · {len(px)} 局</small>
<h2>共享像素策略，十项任务</h2>
<p>三方并行运行相同的题目专用视觉规则。七项已注册任务之外，增加 Button Delay、Simon Says 和 Chase Circle 三项上游 HTML 任务。种子为 {seeds(px)}。</p>
{overview(px, True)}
<p class="note">上表成功数、均分和时间只统计七个注册任务。三项扩展任务另见下表。移动频率为追踪任务总回执数除以总局时。两组策略使用不同种子与并行方式，绝对耗时不宜跨组对比。</p>
{detail(px, "p", "按任务查看像素策略表现")}</section>
<section id="arena"><small>03　/　Skydive-Arena · {len(arena)} 次阶梯测试</small>
<h2>两个实时专项</h2>
<p>各框架使用同一套专项像素规则，以官方种子分别跑一轮。Cups 跟踪换位，Foley 根据屏幕提示和图像判断按键时机，没有使用音频。两项未覆盖完整的 13 题。</p>
{arena_section(arena)}
<p class="note">时延取自单场内每次截图开始至对应输入回执的记录。只计有回执的动作。各专项独立计分。</p></section>
<section id="feedback"><small>04　/　NanoSkyDive · Chase Circle</small>
<h2>连续移动时的动作回执编号</h2>
<p>单独对比 NanoSkyDive 是否把已执行动作的编号传回运行时，用于判断后续画面是否反映了该次输入。</p>
{feedback(*ab) if len(ab) == 2 else "<p>缺少对照数据，尚无法估计变化。</p>"}</section>
<footer><h3>如何解读</h3>
<p>Apple M4 · 24 GB · macOS 26.5.1 · Chromium · 1280 × 800 · 目标采集间隔 {vlm[0]["frameMs"]} ms</p>
<p>结果衡量统一视觉输入、策略与浏览器执行器下的运行时表现。MiniSkydive 使用快速动作循环，FlashCUA 使用流式解析和动作队列，NanoSkyDive 使用单个 S0 控制器。此次没有评估 RedBird 路由、慢脑规划或音视频联合建模。</p>
<p>本页根据逐局 CSV 离线生成。均分对所有局等权，首动作取各局首个回执时刻的中位数，不对分位数求平均。横向滑动可查看宽表。</p></footer></main>
<script>document.querySelectorAll('.tabs').forEach(t=>t.onclick=e=>{{
 if(e.target.tagName!=='BUTTON')return;
 for(const b of t.children){{const active=b===e.target;b.setAttribute('aria-pressed',active);document.getElementById(b.getAttribute('aria-controls')).hidden=!active}}
}})</script></html>"""


STYLE = """
*{box-sizing:border-box}body{margin:0;background:#f2f6f7;color:#163340;font:16px/1.7 system-ui,sans-serif}
header,main{width:min(100% - 28px,1000px);margin:auto}header{padding:30px 4px 8px}
.lead{display:flex;align-items:center;gap:18px;padding:16px 20px;background:#e8f7f3;color:#094f4a;border-radius:12px;margin:18px 0;font-size:15px}.lead b{font-size:clamp(25px,4vw,37px);line-height:1;white-space:nowrap;letter-spacing:-1px}
.brand,nav,.tabs{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.brand{justify-content:space-between;font-size:14px;color:#526b77}
.brand strong{color:#007269;letter-spacing:.5px}.brand strong:before{content:"";display:inline-block;background:#00aa90;width:13px;height:13px;border-radius:50%;margin-right:9px}
h1,h2,h3{line-height:1.25}h1{font-size:clamp(28px,5vw,46px);margin:32px 0 8px;letter-spacing:-.03em}h2{font-size:clamp(22px,4vw,30px);margin:10px 0}
h3{font-size:18px;margin:26px 0 12px}p{margin:8px 0 18px;color:#435c68}strong{color:#143c49}
a,button{font:inherit;font-size:14px;color:#24586b;background:#e5eff1;text-decoration:none;border:0;border-radius:8px;cursor:pointer;padding:6px 12px}
button[aria-pressed=true],a:hover,button:hover{background:#154858;color:white}
section{padding:clamp(16px,4vw,36px);background:white;border:1px solid #dce7eb;margin:18px 0;border-radius:20px;scroll-margin-top:10px}
small{color:#00776d;font-weight:700;letter-spacing:.5px}footer,.note{font-size:14px;color:#526b77}footer{padding:0 10px 28px}
.scroll{overflow-x:auto;margin:14px 0}table{font-variant-numeric:tabular-nums;width:100%;border-collapse:separate;border-spacing:0;white-space:nowrap;text-align:right;font-size:15px}
td,th{padding:12px;border-bottom:1px solid #e2ebee;background:white}th{font-size:13px;background:#f4f8f9;color:#486370;font-weight:600}
td:first-child,th:first-child{position:sticky;left:0;text-align:left;border-right:1px solid #e2ebee}td:first-child{font-weight:550}
.mini{color:#315ec4}.flash{color:#834ac3}.nano{color:#00776d}.track{background:#edf1f4;border-radius:4px;margin:4px 0 0 auto;width:70px}i{display:block;height:5px;border-radius:4px;background:currentColor}
mark,.loss{color:#9d332a;background:#fff0ed;border-radius:6px;padding:3px 5px}.loss{font-size:14px;padding:12px 16px}.loss strong{color:inherit}
@media(max-width:620px){body{font-size:15px}.lead{font-size:13px;padding:12px;gap:12px}td,th{padding:9px 7px;font-size:13px}a,button{padding:5px 8px;font-size:13px}.brand{font-size:12px}header p{font-size:13px}.tabs{gap:5px}}
@media print{body{background:white;font-size:11px}nav,.tabs{display:none}main,header{width:100%}section{padding:12px}tr,table{break-inside:avoid}td,th{padding:6px;font-size:10px}.scroll{overflow:visible}}
"""

if __name__ == "__main__":
    Path(sys.argv[2]).write_text(render(Path(sys.argv[1])), encoding="utf-8")
