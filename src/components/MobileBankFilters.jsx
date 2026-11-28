import React, { useEffect, useState } from "react";
import Modal from "./Modal";

const ALL_LEVELS = [0, 1, 2, 3, 4, 5];
const QUICK_RANGES = [
  { label: "全部难度", min: null, max: null },
  { label: "L0–L1", min: 0, max: 1 },
  { label: "L2–L3", min: 2, max: 3 },
  { label: "L4–L5", min: 4, max: 5 },
];

function difficultyLabel(min, max) {
  if (min === null || max === null) return "全部难度";
  return min === max ? "L" + min : "L" + min + "–L" + max;
}

function difficultySummary(min, max) {
  if (min === null || max === null || (min === 0 && max === 5)) return "难度";
  return "难度 · " + difficultyLabel(min, max);
}

export default function MobileBankFilters({ value, chapters = [], onChange }) {
  const [panel, setPanel] = useState(null);
  const [minLevel, setMinLevel] = useState(0);
  const [maxLevel, setMaxLevel] = useState(5);

  useEffect(() => {
    if (panel !== "difficulty") return;
    setMinLevel(value.level_min ?? 0);
    setMaxLevel(value.level_max ?? 5);
  }, [panel, value.level_min, value.level_max]);

  const activeChapter = chapters.find((chapter) => chapter.name === value.chapter);
  const chapterSummary = value.kp
    ? value.kp
    : value.section
      ? (value.chapter || "章节") + " · " + value.section
      : value.chapter || "章节";

  const selectChapter = (chapter) => {
    onChange({ chapter, section: null, kp: null, page: 1 });
    setPanel(null);
  };

  const selectSection = (section) => {
    onChange({
      chapter: activeChapter?.name || value.chapter || null,
      section,
      kp: null,
      page: 1,
    });
    setPanel(null);
  };

  const selectPreset = (range) => {
    onChange({ level_min: range.min, level_max: range.max, page: 1 });
    setPanel(null);
  };

  const setMinimum = (level) => {
    setMinLevel(level);
    setMaxLevel((current) => Math.max(current, level));
  };

  const setMaximum = (level) => {
    setMaxLevel(level);
    setMinLevel((current) => Math.min(current, level));
  };

  const applyDifficulty = () => {
    const allLevels = minLevel === 0 && maxLevel === 5;
    onChange({
      level_min: allLevels ? null : minLevel,
      level_max: allLevels ? null : maxLevel,
      page: 1,
    });
    setPanel(null);
  };

  return (
    <>
      <div className="bank-mobile-filters" aria-label="题库筛选">
        <button
          type="button"
          className={"bank-filter-trigger " + (value.chapter || value.section || value.kp ? "is-active" : "")}
          onClick={() => setPanel("chapter")}
          aria-haspopup="dialog"
        >
          <span>{chapterSummary}</span>
          <span className="bank-filter-chevron" aria-hidden="true">⌄</span>
        </button>
        <button
          type="button"
          className={"bank-filter-trigger " + (value.level_min !== null && value.level_max !== null ? "is-active" : "")}
          onClick={() => setPanel("difficulty")}
          aria-haspopup="dialog"
        >
          <span>{difficultySummary(value.level_min, value.level_max)}</span>
          <span className="bank-filter-chevron" aria-hidden="true">⌄</span>
        </button>
      </div>

      {panel === "chapter" && (
        <Modal title="选择章节" onClose={() => setPanel(null)} width={520} className="bank-filter-modal">
          <p className="bank-filter-help">按章节筛选，选完自动收起。</p>
          <div className="bank-chapter-options">
            <button
              type="button"
              className={"bank-filter-option " + (!value.chapter && !value.section && !value.kp ? "is-selected" : "")}
              onClick={() => selectChapter(null)}
            >
              <span>全部章节</span>
              <small>{chapters.reduce((sum, chapter) => sum + Number(chapter.count || 0), 0)} 道</small>
            </button>
            {chapters.map((chapter) => (
              <button
                key={chapter.name}
                type="button"
                className={"bank-filter-option " + (value.chapter === chapter.name && !value.section ? "is-selected" : "")}
                onClick={() => selectChapter(chapter.name)}
              >
                <span>{chapter.name}</span>
                <small>{chapter.count} 道</small>
              </button>
            ))}
          </div>
          {activeChapter && (activeChapter.children || []).some((section) => section.count > 0) && (
            <div className="bank-section-refine">
              <div className="bank-filter-subtitle">{activeChapter.name} · 细分小节</div>
              <div className="bank-section-options">
                {activeChapter.children.filter((section) => section.count > 0).map((section) => (
                  <button
                    key={section.name}
                    type="button"
                    className={"bank-filter-option is-compact " + (value.section === section.name ? "is-selected" : "")}
                    onClick={() => selectSection(section.name)}
                  >
                    <span>{section.name}</span>
                    <small>{section.count}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </Modal>
      )}

      {panel === "difficulty" && (
        <Modal title="选择难度范围" onClose={() => setPanel(null)} width={520} className="bank-filter-modal">
          <p className="bank-filter-help">点选范围即可，不需要拖动滑块。</p>
          <div className="bank-quick-ranges">
            {QUICK_RANGES.map((range) => {
              const active = (value.level_min ?? null) === range.min && (value.level_max ?? null) === range.max;
              return (
                <button
                  key={range.label}
                  type="button"
                  className={"bank-filter-option is-compact " + (active ? "is-selected" : "")}
                  onClick={() => selectPreset(range)}
                >
                  {range.label}
                </button>
              );
            })}
          </div>
          <div className="bank-level-editor">
            <div className="bank-filter-subtitle">自定义范围</div>
            <div className="bank-level-row">
              <span>最低</span>
              <div className="bank-level-options" role="group" aria-label="最低难度">
                {ALL_LEVELS.map((level) => (
                  <button
                    key={level}
                    type="button"
                    className={minLevel === level ? "is-selected" : ""}
                    onClick={() => setMinimum(level)}
                  >
                    L{level}
                  </button>
                ))}
              </div>
            </div>
            <div className="bank-level-row">
              <span>最高</span>
              <div className="bank-level-options" role="group" aria-label="最高难度">
                {ALL_LEVELS.map((level) => (
                  <button
                    key={level}
                    type="button"
                    className={maxLevel === level ? "is-selected" : ""}
                    onClick={() => setMaximum(level)}
                  >
                    L{level}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="bank-filter-actions">
            <button type="button" className="btn btn-quiet" onClick={() => {
              setMinLevel(0);
              setMaxLevel(5);
            }}>
              重置
            </button>
            <button type="button" className="btn btn-primary" onClick={applyDifficulty}>
              应用 {difficultyLabel(minLevel, maxLevel)}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
