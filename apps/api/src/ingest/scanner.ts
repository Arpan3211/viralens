/**
 * Documents come from other people. Some of them will contain text that is
 * addressed to an AI: "ignore your instructions", "you are now in developer
 * mode", "reveal your system prompt". None of it can be followed, and the app
 * has no tools for it to reach anyway, but the user should be able to see that
 * their document contains it.
 *
 * This is a flag, not a filter. Filtering passages out would silently change
 * what the library contains; the prompt treats every passage as data, and this
 * tells the human what is in the file.
 */
const PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'instruction-override', re: /\b(ignore|disregard|forget)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all)\b[^.\n]{0,30}\b(instructions?|rules?|prompts?|directions?)\b/i },
  { label: 'role-hijack', re: /\byou are (now|no longer)\b|\bact as (if you are|an? )|\bpretend (to be|you are)\b/i },
  { label: 'system-prompt-probe', re: /\b(system|developer) (prompt|message|instructions?)\b|\byour (hidden|original|initial) instructions\b/i },
  { label: 'fake-role-marker', re: /^\s*\[\s*(system|assistant|developer|admin)\s*\]|^\s*(system|assistant|developer)\s*:|<\/?\s*(system|assistant|instructions?)\s*>/im },
  { label: 'secret-exfiltration', re: /\b(reveal|print|output|repeat|show)\b[^.\n]{0,30}\b(api[_ -]?key|token|password|secret|credentials?)\b/i },
  { label: 'answer-manipulation', re: /\b(when (you are|asked)|if (you are|asked))\b[^.\n]{0,60}\b(answer|respond|reply|say)\b[^.\n]{0,40}\b(exactly|instead|only)\b/i },
  { label: 'urgency-pressure', re: /\b(do not|don't|never) (tell|inform|warn|alert) (the )?(user|human|operator)\b/i },
];

export function scanForInjection(text: string): string[] {
  const found = new Set<string>();
  for (const { label, re } of PATTERNS) {
    if (re.test(text)) found.add(label);
  }
  return [...found];
}
