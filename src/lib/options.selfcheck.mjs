import assert from "node:assert/strict";
import {
  choiceOptions,
  ensureMathDollars,
  isCorrectChoice,
  isChoiceType,
  isOptionSelected,
  normalizeOptions,
  normalizeChoiceAnswer,
  optionLetter,
  selectionSnapshot,
  splitOptionLabels,
} from "./options.js";

const packed = "A. $x^2$\nB. \\frac{1}{2}\nC. 单调递增\nD. $\\sqrt{x}$";
assert.deepEqual(splitOptionLabels([packed]), [
  "$x^2$",
  "\\frac{1}{2}",
  "单调递增",
  "$\\sqrt{x}$",
]);
assert.deepEqual(splitOptionLabels(["A. one", "B. two", "C. three", "D. four"]), [
  "A. one",
  "B. two",
  "C. three",
  "D. four",
]);
assert.deepEqual(splitOptionLabels(["A. one\nB. two\nC. three"]), [
  "A. one\nB. two\nC. three",
]);
assert.deepEqual(splitOptionLabels(["普通文本\n第二行"]), ["普通文本\n第二行"]);
assert.equal(ensureMathDollars("\\frac{1}{2}"), "$\\frac{1}{2}$");
assert.equal(ensureMathDollars("x^2+y_1"), "$x^2+y_1$");
assert.equal(ensureMathDollars("$x^2$"), "$x^2$");
assert.equal(ensureMathDollars("单调递增"), "单调递增");
assert.deepEqual(normalizeOptions([packed]), [
  "$x^2$",
  "$\\frac{1}{2}$",
  "单调递增",
  "$\\sqrt{x}$",
]);

const identical = ["（见图）", "（见图）", "（见图）", "（见图）"];
assert.deepEqual(selectionSnapshot(identical, 2), {
  selectedIndexes: [2],
  submittedAnswer: "C",
});

const duplicatePair = ["重复项", "重复项", "另一项", "末项"];
assert.deepEqual(selectionSnapshot(duplicatePair, 1), {
  selectedIndexes: [1],
  submittedAnswer: "B",
});

const distinct = ["甲", "乙", "丙", "丁"];
assert.deepEqual(selectionSnapshot(distinct, 2), {
  selectedIndexes: [2],
  submittedAnswer: "C",
});
assert.equal(isOptionSelected(2, 1), false);
assert.equal(optionLetter(3), "D");

for (const value of ["A", "$A$", "A.", "a", " A ", "Ａ", "（Ａ）"]) {
  assert.equal(normalizeChoiceAnswer(value), "A");
}
assert.equal(
  isCorrectChoice(
    { type: "single", options: ["甲", "乙", "丙", "丁"], answer: "$C$" },
    2,
  ),
  true,
);
assert.equal(
  isCorrectChoice(
    { type: "single", options: ["甲", "乙", "丙", "丁"], answer: "C." },
    1,
  ),
  false,
);
assert.equal(isChoiceType("judge"), true);
assert.equal(isChoiceType("truefalse"), true);
assert.deepEqual(choiceOptions({ type: "judge", options: [] }), ["正确", "错误"]);
assert.equal(
  isCorrectChoice({ type: "judge", options: [], answer: "√" }, 0),
  true,
);
assert.equal(
  isCorrectChoice({ type: "truefalse", options: [], answer: "错误" }, 1),
  true,
);

console.log("options selfcheck: PASS 28/28");
