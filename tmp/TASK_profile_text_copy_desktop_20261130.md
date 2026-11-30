# 任务：手机端档案文字改成【完全照搬】桌面端，不许自己写

项目：`D:/_scratch/gaoshu-mobile`

## 严重问题

上一轮我把「档案文案」交给你自由发挥，你写出了：

```
…生成练习单时会交给 AI 从候选里挑题并说明理由，没配 Key 就按掌握度排序。
```

**桌面端根本没有这句话。** 用户的要求从头到尾只有一条：**完全沿用桌面端逻辑**。
以后凡是被要求「和桌面端一致」的地方，**照抄桌面端源码，不许改写、不许润色、不许新增句子**。

## 桌面端原文（`D:/gaoshu-recommender/app/ai.py` 的 `profile_text`，逐字照抄）

```python
def profile_text(summary, key=None, base=None, model=None):
    """画像文字：无 Key 用模板拼，永远不空着。"""
    topics = (summary or {}).get("topics") or []
    weakest = topics[0] if topics else None
    n_done = (summary or {}).get("n_done", 0)
    if not key:
        if not n_done:
            text = ("还没有作答记录。建议先做一套 12 道的诊断卷，系统会按你的薄弱点排练习单。"
                    "配置 API Key 后，这里会换成针对你的分析。")
        elif weakest:
            text = ("你已经做了 %d 道题。目前最弱的是「%s」（掌握度 %.2f）。"
                    "下一步建议先把这一节的基础题连做 8 道，做对到 0.7 以上再往上加难度。"
                    "配置 API Key 后，这里会换成 AI 写的分析。" % (n_done, weakest["kp"], weakest["mastery"]))
        else:
            text = "已经做了 %d 道题，继续按练习单推进即可。配置 API Key 后可看 AI 分析。" % n_done
        return {"text": text, "fallback": True, "code": "no_key"}
    prompt = ("根据这份学习档案，写一段 100 字以内的中文建议：短板是什么、下一步做什么。"
              "不要鼓励话，直接说结论。\n" + json.dumps(summary or {}, ensure_ascii=False)[:2500])
    try:
        text = _post_chat([{"role": "system", "content": SYSTEM},
                           {"role": "user", "content": prompt}], key, base, model)
        return {"text": text.strip(), "fallback": False}
    except Exception as e:
        return {"text": "AI 暂时不可用（%s），先按练习单推进。" % _err(e, key), "fallback": True,
                "code": "llm_error"}
```

## 要做的

把手机端 `src/lib/localApi.js` 里 `/api/ai/profile_text` 的实现，**逐字对齐**上面这段的逻辑与文字：

1. **无 Key 的三种情况**，三段文字一个字都不要改（包括标点、`（掌握度 %.2f）` 保留两位小数、
   「12 道的诊断卷」「8 道」「0.7」这些数字）。
2. **有 Key**：调模型，user prompt 用桌面端那句原文：
   `根据这份学习档案，写一段 100 字以内的中文建议：短板是什么、下一步做什么。不要鼓励话，直接说结论。`
   后面接 summary 的 JSON（截断 2500 字）。
3. **调用失败**：返回 `AI 暂时不可用（<原因>），先按练习单推进。`，`fallback: true`、`code: 'llm_error'`。
4. 返回值结构也要一致：`{ text, fallback, code? }`。
5. **不要新增任何解释性句子**（尤其不要出现"交给 AI 从候选里挑题"这类描述）。
6. system prompt 用与桌面端相同的 `SYSTEM`（上一轮已搬过来的那 8 条规范）。

## 验收

把改完后的实现逐行贴出来，和桌面端源码对照，列出：
- 三段无 Key 文字是否完全一致（逐字比对结论）；
- user prompt 是否完全一致；
- 失败文案是否完全一致；
- 有没有任何桌面端没有的句子（必须为「无」）。

## 禁区

- 只改这一个接口的实现，不动其他逻辑。
- 不改 Service Worker、不改壳、不改桌面端。
- 不构建、不部署、不 commit。

## 交付

1. 改后的完整实现代码。
2. 与桌面端逐项对照表。
3. `git diff --stat`。
4. 不构建、不部署、不 commit。
