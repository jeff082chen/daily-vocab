// Read-aloud with the browser's own speech synthesis, American English (R40). The buttons are hidden when
// the device has no speech synthesis or, once the voice list has loaded, no English voice.
const synth = globalThis.speechSynthesis;
let voices = [];
let loaded = false;

function refresh() {
  voices = synth ? synth.getVoices() : [];
  if (voices.length) loaded = true;
}

export function onVoices(cb) {
  if (!synth) return;
  refresh();
  synth.addEventListener?.('voiceschanged', () => { loaded = true; refresh(); cb(); });
}

const english = () => voices.filter((v) => /^en[-_]/i.test(v.lang));

export function canSpeak() {
  if (!synth || typeof globalThis.SpeechSynthesisUtterance !== 'function') return false;
  return !loaded || english().length > 0;
}

function voice() {
  const en = english();
  return en.find((v) => /^en[-_]US$/i.test(v.lang) && v.localService)
    || en.find((v) => /^en[-_]US$/i.test(v.lang)) || en[0] || null;
}

export function speak(text) {
  if (!canSpeak() || !text) return;
  const u = new SpeechSynthesisUtterance(String(text).replace(/\*\*/g, ''));
  u.lang = 'en-US';
  const v = voice();
  if (v) u.voice = v;
  u.rate = 0.9;
  synth.cancel();
  synth.speak(u);
}
