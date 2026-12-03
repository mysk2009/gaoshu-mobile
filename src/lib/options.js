/**
 * Rendering fallbacks for legacy/malformed option cells. These functions are
 * deliberately side-effect free so they can also be exercised without React.
 */

const LABEL_LINE_RE = /(^|\r?\n)\s*([A-Da-d])\s*[.．、:：]\s*/g;
const LATEX_HINT_RE = /\\[A-Za-z]+|(^|[^\\])[\^_]/;

export function splitOptionLabels(options) {
  const items = Array.isArray(options) ? options.map((value) => String(value ?? "")) : [];
  if (items.length !== 1 || !/[\r\n]/.test(items[0])) return items;

  const source = items[0];
  const markers = [];
  let match;
  LABEL_LINE_RE.lastIndex = 0;
  while ((match = LABEL_LINE_RE.exec(source)) !== null) {
    markers.push({
      label: match[2].toUpperCase(),
      index: match.index,
      contentStart: match.index + match[0].length,
    });
  }

  if (markers.length !== 4 || markers.map(({ label }) => label).join("") !== "ABCD") {
    return items;
  }

  const parts = markers.map((marker, index) => {
    const end = index + 1 < markers.length ? markers[index + 1].index : source.length;
    return source.slice(marker.contentStart, end).trim();
  });
  return parts.every(Boolean) ? parts : items;
}

export function ensureMathDollars(value) {
  const text = String(value ?? "");
  if (!text.trim() || text.includes("$")) return text;
  return LATEX_HINT_RE.test(text) ? `$${text}$` : text;
}

export function normalizeOptions(options) {
  return splitOptionLabels(options).map(ensureMathDollars);
}

export function optionLetter(index) {
  return Number.isInteger(index) && index >= 0 && index < 4 ? "ABCD"[index] : "";
}

const CHOICE_TYPES = new Set(["single", "judge", "truefalse"]);
const JUDGE_TYPES = new Set(["judge", "truefalse"]);
const ANSWER_ALIASES = new Map([
  ["正确", "正确"],
  ["对", "正确"],
  ["是", "正确"],
  ["TRUE", "正确"],
  ["T", "正确"],
  ["√", "正确"],
  ["✓", "正确"],
  ["1", "正确"],
  ["错误", "错误"],
  ["错", "错误"],
  ["否", "错误"],
  ["FALSE", "错误"],
  ["F", "错误"],
  ["×", "错误"],
  ["✗", "错误"],
  ["X", "错误"],
  ["0", "错误"],
]);

const compactChoice = (value) => String(value ?? "")
  .trim()
  .replace(/\$/g, "")
  .replace(/\s+/g, "");

export function isChoiceType(type) {
  return CHOICE_TYPES.has(String(type || "").trim().toLowerCase());
}

export function isJudgeType(type) {
  return JUDGE_TYPES.has(String(type || "").trim().toLowerCase());
}

export function normalizeChoiceAnswer(value) {
  const text = compactChoice(value)
    .replace(/[Ａ-Ｄａ-ｄ]/g, (char) =>
      String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/\\(?:mathrm|text|mathbf|operatorname)\s*\{([^{}]*)\}/g, "$1");
  const letter = /^[（(\[【]?([A-Za-z])[）)\]】]?[.．、,，:：;；。]?$/.exec(text);
  return letter ? letter[1].toUpperCase() : text.toUpperCase();
}

function normalizeChoiceText(value) {
  return compactChoice(value).replace(/[.。、,，:：;；]+$/g, "");
}

function truthValue(value) {
  const text = normalizeChoiceText(value);
  return ANSWER_ALIASES.get(text.toUpperCase()) || ANSWER_ALIASES.get(text) || "";
}

export function choiceOptions(question) {
  const options = normalizeOptions(question?.options);
  if (options.length === 0 && isJudgeType(question?.type)) {
    return ["正确", "错误"];
  }
  return options;
}

export function isCorrectChoice(question, selectedIndex) {
  if (!isChoiceType(question?.type)) return false;
  const options = choiceOptions(question);
  if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= options.length) {
    return false;
  }

  const answer = normalizeChoiceAnswer(question.answer);
  const selectedLetter = optionLetter(selectedIndex) || String(selectedIndex + 1);
  if (answer === selectedLetter) return true;

  const selectedOption = options[selectedIndex];
  if (answer && normalizeChoiceText(answer) === normalizeChoiceText(selectedOption)) {
    return true;
  }

  return isJudgeType(question.type)
    && Boolean(truthValue(question.answer))
    && truthValue(question.answer) === truthValue(selectedOption);
}

// Kept for callers that only care about the historical single-choice API.
export function isSingleChoiceCorrect(question, selectedIndex) {
  return isCorrectChoice(question, selectedIndex);
}

export function isOptionSelected(selectedIndex, index) {
  return Number.isInteger(selectedIndex) && selectedIndex === index;
}

export function selectionSnapshot(options, selectedIndex) {
  const items = Array.isArray(options) ? options : [];
  return {
    selectedIndexes: items
      .map((_value, index) => index)
      .filter((index) => isOptionSelected(selectedIndex, index)),
    submittedAnswer: optionLetter(selectedIndex),
  };
}
