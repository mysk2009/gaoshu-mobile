import React, { useEffect, useState } from "react";
import {
  VISION_PRESETS,
  probeVision,
  readLlmConfig,
  saveLlmConfig,
} from "../lib/llm";
import "../styles/vision-settings.css";

function presetIndex(config) {
  const index = VISION_PRESETS.findIndex((preset) => (
    preset.base
    && preset.base === config.base
    && preset.model === config.model
  ));
  return index >= 0 ? index : VISION_PRESETS.length - 1;
}

export default function VisionModelSettings({ onSaved }) {
  const [config, setConfig] = useState(readLlmConfig);
  const [preset, setPreset] = useState(() => presetIndex(readLlmConfig()));
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState(null);
  const [saved, setSaved] = useState("");

  useEffect(() => {
    const current = readLlmConfig();
    setConfig(current);
    setPreset(presetIndex(current));
  }, []);

  const choosePreset = (index) => {
    setPreset(index);
    const value = VISION_PRESETS[index];
    if (value?.base) {
      setConfig((current) => ({
        ...current,
        base: value.base,
        model: value.model,
      }));
    } else {
      setConfig((current) => ({ ...current, base: "", model: "" }));
    }
    setProbe(null);
    setSaved("");
  };

  const update = (key, value) => {
    setConfig((current) => ({ ...current, [key]: value }));
    setProbe(null);
    setSaved("");
  };

  const save = () => {
    const result = saveLlmConfig(config);
    setConfig(result);
    setSaved("已保存");
    onSaved?.(result);
  };

  const test = async () => {
    if (testing) return;
    const result = saveLlmConfig(config);
    setConfig(result);
    setTesting(true);
    setProbe(null);
    try {
      const value = await probeVision(result);
      setProbe(value);
    } catch (error) {
      setProbe({ vision: null, reason: error.message || "暂时无法确认" });
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="vision-model-settings" data-vision-model-settings>
      <div className="vision-model-heading">
        <div>
          <span className="label">看图模型</span>
          <h2>视觉模型设置</h2>
        </div>
        <span className={`vision-model-badge${probe?.vision === true ? " is-ok" : ""}`}>
          {probe?.vision === true
            ? "已确认可看图"
            : probe?.uncertain
              ? "暂时无法确认"
            : probe?.vision === false
              ? "不可用"
              : "真实探测"}
        </span>
      </div>
      <p className="vision-model-note">
        图片需要支持视觉的模型。DeepSeek Chat 和智谱 GLM-4V 均可使用，选图时会先真实请求探测一次。
      </p>

      <label className="vision-model-field">
        <span>模型预设</span>
        <select
          className="input"
          value={preset}
          onChange={(event) => choosePreset(Number(event.target.value))}
        >
          {VISION_PRESETS.map((item, index) => (
            <option key={item.name} value={index}>{item.name}</option>
          ))}
        </select>
      </label>

      <label className="vision-model-field">
        <span>接口地址</span>
        <input
          className="input"
          type="url"
          inputMode="url"
          value={config.base}
          placeholder="https://…"
          onChange={(event) => {
            setPreset(VISION_PRESETS.length - 1);
            update("base", event.target.value);
          }}
        />
      </label>

      <label className="vision-model-field">
        <span>模型名</span>
        <input
          className="input"
          value={config.model}
          placeholder="glm-4v-flash"
          onChange={(event) => {
            setPreset(VISION_PRESETS.length - 1);
            update("model", event.target.value);
          }}
        />
      </label>

      <label className="vision-model-field">
        <span>API Key</span>
        <input
          className="input"
          type="password"
          autoComplete="off"
          value={config.key}
          placeholder="填写对应平台的 Key"
          onChange={(event) => update("key", event.target.value)}
        />
      </label>

      <div className="vision-model-actions">
        <button type="button" className="btn btn-primary btn-sm" onClick={save}>
          保存模型
        </button>
        <button type="button" className="btn btn-sm" disabled={testing} onClick={test}>
          {testing ? "正在真实探测…" : "探测看图能力"}
        </button>
        {saved && <span className="vision-model-saved">{saved}</span>}
      </div>

      {probe && (
        <p
          className={`vision-model-probe${probe.vision === false ? " is-error" : ""}`}
          data-vision-probe-result
          data-vision={String(probe.vision)}
        >
          {probe.reason}
        </p>
      )}
    </section>
  );
}
