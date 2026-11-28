import { useState } from 'react'
import SiteNav from './SiteNav'
import {
  DEFAULT_LLM_BASE,
  DEFAULT_LLM_MODEL,
  clearLlmConfig,
  readLlmConfig,
  saveLlmConfig,
} from '../lib/llm'

export default function SettingsPage({
  onBack,
  backLabel = '返回题库',
  notice: incomingNotice = '',
}) {
  const [config, setConfig] = useState(readLlmConfig)
  const [notice, setNotice] = useState('')

  function update(field, value) {
    setConfig((current) => ({ ...current, [field]: value }))
    setNotice('')
  }

  function save(event) {
    event.preventDefault()
    saveLlmConfig(config)
    setConfig(readLlmConfig())
    setNotice('已保存到本机 localStorage')
  }

  function clear() {
    clearLlmConfig()
    setConfig({
      key: '',
      base: DEFAULT_LLM_BASE,
      model: DEFAULT_LLM_MODEL,
    })
    setNotice('已清除本机模型配置')
  }

  return (
    <main className="page settings-page">
      <SiteNav active="settings" />

      <nav className="practice-nav settings-nav">
        <button type="button" className="back-button" onClick={onBack}>
          <span aria-hidden="true">←</span>
          {backLabel}
        </button>
      </nav>

      <header className="profile-hero compact-hero">
        <span className="eyebrow">LOCAL MODEL SETTINGS</span>
        <h1>AI 讲解设置</h1>
        <p>密钥只保存在本机浏览器，并且只允许发送到 DeepSeek 官方域名。</p>
      </header>

      {incomingNotice === 'missing-key' && (
        <p className="settings-alert" role="alert">
          还没填模型密钥
        </p>
      )}

      <form className="settings-card" onSubmit={save}>
        <label htmlFor="llm-key">
          <span>DeepSeek API Key</span>
          <input
            id="llm-key"
            type="password"
            autoComplete="off"
            spellCheck="false"
            value={config.key}
            onChange={(event) => update('key', event.target.value)}
            placeholder="sk-..."
          />
        </label>

        <label htmlFor="llm-base">
          <span>接口地址</span>
          <input
            id="llm-base"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck="false"
            value={config.base}
            onChange={(event) => update('base', event.target.value)}
            placeholder={DEFAULT_LLM_BASE}
          />
          <small>为防止密钥外泄，只接受 https://api.deepseek.com。</small>
        </label>

        <label htmlFor="llm-model">
          <span>模型</span>
          <input
            id="llm-model"
            type="text"
            autoComplete="off"
            spellCheck="false"
            value={config.model}
            onChange={(event) => update('model', event.target.value)}
            placeholder={DEFAULT_LLM_MODEL}
          />
        </label>

        <div className="settings-actions">
          <button type="submit" className="primary-button">
            保存设置
          </button>
          <button type="button" className="settings-clear" onClick={clear}>
            清除本机配置
          </button>
        </div>
        {notice && (
          <p className="settings-notice" role="status">
            {notice}
          </p>
        )}
      </form>

      <section className="privacy-note">
        <strong>密钥流向</strong>
        <p>
          做题页调用讲解时，题干、标准答案、参考解析和密钥会直接发往
          api.deepseek.com。档案页的统计始终只在本机 IndexedDB 计算。
        </p>
      </section>
    </main>
  )
}
