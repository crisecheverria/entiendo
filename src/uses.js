import { RULES } from './definition-rules.js';
import { familyOf, languageOf } from './languages.js';
import { isComment, isString, isTestModule, parseTree } from './syntax-tree.js';

const WORD = /[A-Za-z_][A-Za-z0-9_]*/g;
const wordsIn = (text) => text.match(WORD) ?? [];

// In Markdown only code names code: the rest is prose, where `process` is just a word.
const MARKDOWN = /\.(md|mdx|markdown)$/i;
const MARKDOWN_CODE = /^(```|~~~)[^\n]*\n[\s\S]*?^\1|`[^`\n]+`/gm;
const codeIn = (file, text) => (MARKDOWN.test(file) ? (text.match(MARKDOWN_CODE) ?? []).join('\n') : text);

// A string that is one name or path may name code. In a longer one only what looks like
// code does: `{name}`, `.name`, `#name`, `name(`.
const CODE_IN_TEXT = /[.#:{$@&/|`'"]([A-Za-z_]\w*)|([A-Za-z_]\w*)(?=[(}])/g;
const namesInString = (text) => (/\s/.test(text.trim()) ? [...text.matchAll(CODE_IN_TEXT)].map((match) => match[1] ?? match[2]) : wordsIn(text));

// `//go:linkname local remote` and `//export name` are read by the compiler.
const DIRECTIVE = /^\/\/(go:|export )/;

const EXACT = /^(["'])([A-Za-z_]\w*)\1$/;

const isDefinedName = (leaf, rule) => !rule.isDynamic && leaf.field === 'name' && (rule.types.includes(leaf.parent.type) || Boolean(rule.defines?.(leaf.parent)));

// The names one node of the tree says itself, with what tells which definition is meant.
const namesSaid = (node, text, rule) => {
  const own = text.slice(node.start, node.end);
  if (isComment(node)) return DIRECTIVE.test(own) ? wordsIn(own).map((name) => ({ name })) : [];
  if (isString(node)) return [...new Set(namesInString(own))].map((name) => ({ name, isQuoted: EXACT.test(own) }));
  if (node.children.length > 0 || isDefinedName(node, rule)) return [];
  // Rust writes a name that is also a keyword as `r#async`.
  return [{ name: own.replace(/^r#/, ''), leaf: node }];
};

const codeInside = (node) => (isString(node) ? node.children.filter((c) => c.type === 'interpolation') : node.children);

// Every place in the tree's code or strings that may use one of the names.
const usesInTree = (root, { file, text, names, isTest }) => {
  const rule = RULES[familyOf(file)];
  const visit = (node, inTest) => {
    const tested = inTest || isTestModule(node, text);
    const own = namesSaid(node, text, rule)
      .filter(({ name }) => names.has(name))
      .map(({ leaf, ...said }) => ({ ...said, file, start: node.start, end: node.end, isTest: tested, ...(leaf && rule.describeUse?.(leaf, text)) }));
    return [...own, ...codeInside(node).flatMap((c) => visit(c, tested))];
  };
  return visit(root, isTest);
};

// Configs, docs and other languages count too: they name code in ways only a person can tell.
const usesInText = ({ file, text, names, isTest }) => {
  const code = codeIn(file, text);
  const quoted = new Set([...code.matchAll(/(["'])([A-Za-z_]\w*)\1/g)].map((match) => match[2]));
  return [...new Set(wordsIn(code))].filter((name) => names.has(name)).map((name) => ({ name, file, start: -1, end: -1, isTest, isQuoted: quoted.has(name) }));
};

export const findUses = async (source) => {
  const { file, text, names, families } = source;
  const mentions = wordsIn(text).some((name) => names.has(name));
  if (!mentions) return [];
  return families.has(familyOf(file)) && languageOf(file) ? usesInTree(await parseTree(text, languageOf(file).wasm), source) : usesInText(source);
};

const isInside = (use, definition) => use.file === definition.file && use.start >= definition.start && use.end <= definition.end;

// Reflection and configs name private code of another file in quotes.
const isInReach = (use, definition) => !definition.isPrivate || use.isQuoted || use.file === definition.file;

const reaches = (use, definition, hierarchy) =>
  !isInside(use, definition) && isInReach(use, definition) && RULES[familyOf(definition.file)].isUseOf(use, definition, hierarchy);

const isNameOf = (use, definition) => use.file === definition.file && use.start >= definition.nameStart && use.end <= definition.nameEnd;

// Of the definitions of one name. A use inside another of them, as when one overload calls
// the next, counts only if that one is used itself, or could be from outside.
const aliveOfName = (same, uses, hierarchy) => {
  const alive = new Set(same.filter((d) => RULES[familyOf(d.file)].mayOverride?.(d, hierarchy)));
  const inFile = Map.groupBy(same, (d) => d.file);
  const near = (use) => inFile.get(use.file) ?? [];
  const candidates = uses
    .filter((use) => !near(use).some((d) => isNameOf(use, d)))
    .map((use) => ({ use, holders: near(use).filter((d) => !d.isPublic && isInside(use, d)) }));
  const heldBy = new Map(same.map((d) => [d, candidates.filter(({ holders }) => holders.includes(d))]));
  const counting = new Set();
  const count = (list) => list.filter(({ holders }) => holders.every((d) => alive.has(d))).forEach((candidate) => counting.add(candidate));
  const keep = (d) => {
    alive.add(d);
    count(heldBy.get(d));
  };
  count(candidates);
  // A Set grows while it is walked: each definition found makes the uses inside it count.
  for (const { use } of counting) same.filter((d) => !alive.has(d) && reaches(use, d, hierarchy)).forEach(keep);
  return alive;
};

// The definitions something uses.
export const findAlive = (definitions, uses, hierarchy) =>
  new Set([...Map.groupBy(definitions, (d) => d.name)].flatMap(([name, same]) => [...aliveOfName(same, uses.get(name), hierarchy)]));
