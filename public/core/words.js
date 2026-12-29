// A sorted, newline-separated word list, searched in place so it costs no set-up time.
export class WordList {
  constructor(text) {
    this.text = text;
  }
  // 0: nothing starts with this. 1: a word starts with it. 2: it is a word.
  find(word) {
    const t = this.text;
    let lo = 0;
    let hi = t.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const start = t.lastIndexOf('\n', mid - 1) + 1;
      const end = t.indexOf('\n', start);
      if (t.slice(start, end) < word) lo = end + 1;
      else hi = start;
    }
    if (!t.startsWith(word, lo)) return 0;
    return t[lo + word.length] === '\n' ? 2 : 1;
  }
  has(word) {
    return this.find(word) === 2;
  }
}

export const cleanWord = (w) => String(w ?? '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 25);

export const cleanDefinition = (d) => (typeof d === 'string' ? d : '').replace(/\s+/g, ' ').trim().slice(0, 200);

// A definition has to say something other than the word itself.
export function defines(word, definition) {
  const letters = cleanDefinition(definition).toLowerCase().replace(/[^\p{L}]/gu, '');
  return letters.length >= 3 && letters !== word;
}

export const emptyChanges = () => ({ added: [], removed: [], definitions: {} });

// Folds one set of changes into another; where they disagree, `from` wins.
export function mergeChanges(into, from) {
  const move = (words, to, other) => {
    for (const w of words || []) {
      if (other.includes(w)) other.splice(other.indexOf(w), 1);
      if (!to.includes(w)) to.push(w);
    }
    to.sort();
  };
  move(from?.added, into.added, into.removed);
  move(from?.removed, into.removed, into.added);
  Object.assign(into.definitions, from?.definitions);
  for (const w of into.removed) delete into.definitions[w];
  return into;
}

// The base list plus one family's own changes:
// {added: [], removed: [], definitions: {word: {text, by}}}. Added words need a definition.
export class Dictionary {
  constructor(base, changes) {
    this.base = base;
    this.changes = changes;
    changes.definitions ||= {}; // rooms saved before definitions existed
  }
  has(word) {
    if (this.changes.removed.includes(word)) return false;
    return this.changes.added.includes(word) || this.base.has(word);
  }
  // True if allowing this word would add something the base list lacks.
  isNew(word) {
    return !this.base.has(word) && !this.changes.added.includes(word);
  }
  // Returns false, changing nothing, if a new word comes without a definition.
  set(word, allowed, definition, by = '') {
    const { added, removed, definitions } = this.changes;
    if (allowed && this.isNew(word) && !defines(word, definition)) return false;
    // New words get a definition; a family word's definition can also be rewritten.
    if (allowed && !this.base.has(word) && defines(word, definition)) {
      definitions[word] = { text: cleanDefinition(definition), by: String(by).slice(0, 14), at: Date.now() };
    }
    if (!allowed) delete definitions[word];
    const drop = (list) => list.includes(word) && list.splice(list.indexOf(word), 1);
    drop(added);
    drop(removed);
    if (allowed && !this.base.has(word)) added.push(word);
    if (!allowed && this.base.has(word)) removed.push(word);
    added.sort();
    removed.sort();
    this.onChange?.();
    return true;
  }
}
