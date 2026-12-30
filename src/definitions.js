import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { child, RULES } from './definition-rules.js';
import { isTestFile } from './git.js';
import { familyOf, languageOf } from './languages.js';
import { isInTestModule, parseTree } from './syntax-tree.js';
import { findUses, findAlive } from './uses.js';

const LOCK_OR_BINARY = /(^|[-.])lock(\.\w+)?$|\.(png|jpe?g|gif|ico|icns|webp|pdf|woff2?|ttf|otf|zip|gz|jar|wasm|node|so|dylib|mp[34]|wav)$/i;
const MAX_BYTES = 1024 * 1024;
const LAST_WORD = /[A-Za-z_][A-Za-z0-9_]*(?=\W*$)/;

const nameNodeOf = (node, rule) => (rule.types.includes(node.type) || rule.defines?.(node) ? child(node, 'name') : null);

const collect = (node, context) => {
  const { rule, text, file } = context;
  if (isInTestModule(node, text)) return [];
  const nameNode = nameNodeOf(node, rule);
  const name = nameNode && LAST_WORD.exec(text.slice(nameNode.start, nameNode.end))?.[0];
  const inside = node.children.flatMap((c) => collect(c, context));
  if (!name || rule.calledElsewhere(node, name, text)) return inside;
  const own = { name, file, line: node.line, nameStart: nameNode.start, nameEnd: nameNode.end, start: node.start, end: node.end, isPrivate: Boolean(rule.isPrivate?.(node)), isPublic: Boolean(rule.isPublic(node, name, text, file)), ...rule.describe?.(node, text) };
  return [own, ...inside];
};

const readText = (file) => {
  const stats = statSync(file, { throwIfNoEntry: false });
  return stats?.isFile() && stats.size <= MAX_BYTES ? readFileSync(file, 'utf8') : '';
};

export const readDefinitions = async (repo, file) => {
  const language = languageOf(file);
  const text = readFileSync(path.join(repo, file), 'utf8');
  return collect(await parseTree(text, language.wasm), { rule: RULES[language.extensions[0]], text, file });
};

const isWithin = (inner, outer) => inner !== outer && inner.start >= outer.start && inner.end <= outer.end;

// Of an unused type only the type is worth telling, not everything in it.
export const outermost = (definitions) =>
  [...Map.groupBy(definitions, (d) => d.file).values()].flatMap((inFile) => inFile.filter((d) => !inFile.some((other) => isWithin(d, other) && (d.isTested || !other.isTested))));

// The definitions nothing uses, and those only tests use.
export const unusedDefinitions = async (repo, files, definitions) => {
  const names = new Set(definitions.map((d) => d.name));
  const families = new Set(definitions.map((d) => familyOf(d.file)));
  const uses = new Map([...names].map((name) => [name, []]));
  const types = [];
  for (const file of files.filter((name) => !LOCK_OR_BINARY.test(name))) {
    const text = readText(path.join(repo, file));
    if (families.has(familyOf(file))) types.push(...(RULES[familyOf(file)]?.readTypes?.(text) ?? []));
    const found = await findUses({ file, text, names, families, isTest: isTestFile(file) });
    found.forEach((use) => uses.get(use.name).push(use));
  }
  const hierarchy = RULES['.java'].createHierarchy(types);
  const alive = findAlive(definitions, uses, hierarchy);
  const live = findAlive(definitions, new Map([...uses].map(([name, all]) => [name, all.filter((use) => !use.isTest)])), hierarchy);
  return definitions.filter((d) => !live.has(d)).map((d) => ({ ...d, isTested: alive.has(d) }));
};

const MODULE_DECLARATION = /\bmod\s+(?:r#)?(\w+)\s*;/g;
const CARGO_ENTRY = /(^|\/)(build|main|lib)\.rs$|(^|\/)(bin|examples|benches|tests)\//;

// A .rs file that no `mod` names isn't compiled at all, and the compiler never says so.
export const orphanRustFiles = (repo, sources, texts) => {
  const rustFiles = sources.filter((file) => file.endsWith('.rs'));
  const declared = new Set(rustFiles.flatMap((file) => [...readText(path.join(repo, file)).matchAll(MODULE_DECLARATION)].map((m) => m[1])));
  const candidates = rustFiles.filter((file) => {
    const stem = path.posix.basename(file, '.rs');
    return !CARGO_ENTRY.test(file) && !declared.has(stem === 'mod' ? path.posix.basename(path.posix.dirname(file)) : stem);
  });
  if (candidates.length === 0) return [];
  // #[path = "x.rs"], include!("x.rs") and Cargo.toml name the file itself.
  const everything = texts.filter((file) => /\.(rs|toml)$/.test(file)).map((file) => readText(path.join(repo, file))).join('\n');
  return candidates.filter((file) => !everything.includes(path.posix.basename(file)));
};
