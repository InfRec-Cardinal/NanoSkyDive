const stopWords = /^(?:stop|pause|cancel|停|停止|停下|暂停|取消|别动|不要点了)$/iu;

function clean(text) {
  return text.trim().replace(/[。！!.，,？?]+$/u, "").trim();
}

function targetName(text) {
  return clean(text).replace(/^(?:请)?(?:点击|按下|点一下|点|click\s+)\s*/iu, "").toLowerCase();
}

function nextCommand(instruction, completed) {
  const text = instruction.split(/\s*>\s*/u)[completed];
  if (text === undefined) return { name: "done", arguments: {} };
  const match = /^(type|press) (.+)$/iu.exec(text);
  if (match) {
    const name = match[1].toLowerCase();
    return { name, arguments: { [name === "type" ? "text" : "key"]: match[2] } };
  }
  return targetName(text);
}

export function clickTarget(frame, label) {
  const matches = frame.targets.filter(t => t.label.toLowerCase() === label.toLowerCase());
  if (matches.length !== 1) return { name: "wait", arguments: {} };
  const { x, y } = matches[0];
  return { name: "click", arguments: { x, y } };
}

// A deterministic, model-free S0. Only advance on delivered commands.
export function createLabelPolicy() {
  let completed;
  return {
    id: "controls",
    reset() { completed = 0; },
    decide({ observation, task, feedback, previousCandidateId, route }) {
      if (feedback?.committed && previousCandidateId === route.candidateId) completed++;
      const command = nextCommand(task.instruction, completed);
      const action = typeof command === "string" ? clickTarget(observation.frame, command) : command;
      return { action };
    },
  };
}

// Speech and explicit input share a single authority. A late ASR final cannot
// re-arm an older goal after keyboard takeover or a newer utterance.
export function createCommands(session, { onResult = () => {}, onText = () => {}, partial = false } = {}) {
  let currentUtterance, accepted;
  function submit(text) {
    const goal = text.trim();
    if (!goal || stopWords.test(clean(goal))) {
      session.stop("operator stopped");
      return;
    }
    const result = session.setGoal(goal);
    result.then(onResult);
    return result;
  }
  return {
    input(text) { currentUtterance = undefined; return submit(text); },
    onAudio: session.audio,
    onSpeechStart({ utterance }) {
      currentUtterance = utterance;
      accepted = null;
      session.stop("speech started");
    },
    onTranscript({ text, utterance, final }) {
      if (currentUtterance !== utterance) return;
      onText({ text, utterance, final });
      const value = clean(text);
      if (final) currentUtterance = undefined;
      if (value === accepted || (!final && !partial && !stopWords.test(value))) return;
      accepted = value;
      submit(value);
    },
  };
}
