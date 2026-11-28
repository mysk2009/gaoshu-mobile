const norm = (s) =>
  String(s || '')
    .replace(/[\s$，。；：、,.;:!?（）()【】[\]]/g, '')
    .toLowerCase()

const optionLetter = (index) => String.fromCharCode(65 + Number(index))

export const matchesSingleAnswer = (question, selectedIndex) =>
  norm(optionLetter(selectedIndex)) === norm(question.answer)

export const matchesTextAnswer = (question, value) =>
  norm(value) === norm(question.answer)
