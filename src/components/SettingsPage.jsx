import { useState } from 'react'
import SiteNav from './SiteNav'
import {
  DEFAULT_LLM_BASE,
  DEFAULT_LLM_MODEL,
  clearLlmConfig,
  readLlmConfig,
  saveLlmConfig,
} from '../lib/llm'
import {
  readCloudSyncConfig,
  saveCloudSyncConfig,
  syncCloudQuestions,
} from '../lib/sync'

export default function SettingsPage({
  onBack,
  backLabel = '返回题库',
  notice: incomingNotice = '',
  onQuestionsChanged,
}) {
  const [config, setConfig] = useState(readLlmConfig)
  const [notice, setNotice] = useState('')
  const [cloudConfig, setCloudConfig] = useState(readCloudSyncConfig)
  const [syncing, setSyncing] = useState(false)
  const [syncProgress, setSyncProgress] = useState(null)
  const [syncResult, setSyncResult] = useState(null)
  const [syncError, setSyncError] = useState('')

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

  function updateCloud(field, value) {
    setCloudConfig((current) => ({ ...current, [field]: value }))
    setSyncProgress(null)
    setSyncResult(null)
    setSyncError('')
  }

  async function syncCloud(event) {
    event.preventDefault()
    if (syncing) return

    setSyncing(true)
    setSyncError('')
    setSyncResult(null)
    setSyncProgress({ phase: 'checking', message: '正在准备同步…' })

    try {
      const savedConfig = saveCloudSyncConfig(cloudConfig)
      setCloudConfig(savedConfig)
      const result = await syncCloudQuestions({
        config: savedConfig,
        onProgress: setSyncProgress,
      })

      if (result.status === 'synced') {
        await onQuestionsChanged?.()
      }
      setSyncResult(result)
    } catch (error) {
      setSyncProgress(null)
      setSyncError(
        error?.message || '同步失败，请检查网络和班级码后重试',
      )
    } finally {
      setSyncing(false)
    }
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
        <span className="eyebrow">LOCAL + CLOUD SETTINGS</span>
        <h1>设置</h1>
        <p>管理云端题库增量同步，以及只保存在本机的 AI 讲解配置。</p>
      </header>

      {incomingNotice === 'missing-key' && (
        <p className="settings-alert" role="alert">
          还没填模型密钥
        </p>
      )}

      <section className="cloud-sync-section" aria-labelledby="cloud-sync-title">
        <div className="cloud-sync-heading">
          <div>
            <span className="eyebrow">CLOUD INCREMENTAL SYNC</span>
            <h2 id="cloud-sync-title">云端同步</h2>
          </div>
          {syncing && <span className="cloud-sync-badge">同步中</span>}
        </div>

        <form className="settings-card cloud-sync-card" onSubmit={syncCloud}>
          <label htmlFor="cloud-base">
            <span>云端地址</span>
            <input
              id="cloud-base"
              type="url"
              inputMode="url"
              autoComplete="url"
              spellCheck="false"
              value={cloudConfig.base}
              onChange={(event) => updateCloud('base', event.target.value)}
              placeholder="https://gaoshu-cloud.onrender.com"
            />
            <small>自动兼容根路径和 /api 前缀。</small>
          </label>

          <label htmlFor="cloud-class-code">
            <span>班级码</span>
            <input
              id="cloud-class-code"
              type="text"
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck="false"
              value={cloudConfig.classCode}
              onChange={(event) =>
                updateCloud('classCode', event.target.value.toUpperCase())
              }
              placeholder="例如 F34F05"
            />
          </label>

          <label htmlFor="cloud-class-secret">
            <span>班级口令（云端启用时填写）</span>
            <input
              id="cloud-class-secret"
              type="password"
              autoComplete="off"
              spellCheck="false"
              value={cloudConfig.classSecret}
              onChange={(event) =>
                updateCloud('classSecret', event.target.value)
              }
              placeholder="没有口令可留空"
            />
            <small>只保存在本机 localStorage，并仅随题库同步请求发送。</small>
          </label>

          <button
            type="submit"
            className="primary-button cloud-sync-button"
            disabled={syncing}
          >
            {syncing ? '正在同步…' : '立即同步'}
          </button>

          {syncProgress && (
            <p className={`cloud-sync-progress is-${syncProgress.phase}`} role="status">
              {syncProgress.message}
            </p>
          )}

          {syncResult?.status === 'up-to-date' && (
            <p className="cloud-sync-result" role="status">
              已是最新：本地 seq {syncResult.localSeq}，云端 seq{' '}
              {syncResult.cloudSeq}
            </p>
          )}

          {syncResult?.status === 'synced' && (
            <p className="cloud-sync-result" role="status">
              同步完成：拉取 {syncResult.fetched} 条，新增{' '}
              {syncResult.added} 道 / 更新 {syncResult.updated} 道 / 删除{' '}
              {syncResult.removed} 道；本地题数 {syncResult.beforeCount} →{' '}
              {syncResult.afterCount}，已写入 seq {syncResult.cloudSeq}。
            </p>
          )}

          {syncError && (
            <div className="cloud-sync-error" role="alert">
              <strong>同步未完成</strong>
              <span>{syncError}</span>
              <small>本地题库保持原样，可检查网络或配置后重试。</small>
            </div>
          )}
        </form>
      </section>

      <div className="settings-section-divider">
        <span className="eyebrow">LOCAL AI SETTINGS</span>
        <h2>AI 讲解设置</h2>
      </div>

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
