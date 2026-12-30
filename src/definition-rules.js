import { JAVA } from './java-rules.js';
import { child } from './java-types.js';

export { child };
const inside = (node, test) => Boolean(node.parent) && (test(node.parent) || inside(node.parent, test));

const HARMLESS_ATTRIBUTE = /^#\[(derive|inline|must_use|allow|expect|doc|deprecated|cold|track_caller)\b/;

const rustAttributes = (node, text) => {
  const siblings = node.parent.children;
  const found = [];
  for (let i = siblings.indexOf(node) - 1; ['attribute_item', 'line_comment', 'block_comment'].includes(siblings[i]?.type); i -= 1) found.push(text.slice(siblings[i].start, siblings[i].end));
  return found.filter((attribute) => attribute.startsWith('#['));
};

const isPub = (node, text) => node.children.some((c) => c.type === 'visibility_modifier' && text.slice(c.start, c.end) === 'pub');

// ── Rust ──

const isCalled = (node) => (node.parent.type === 'generic_function' ? isCalled(node.parent) : node.parent.type === 'call_expression' && node.field === 'function');

const describeRustUse = (leaf) => {
  // Inside a macro nothing says what a name is.
  if (inside(leaf, (n) => n.type === 'token_tree') || leaf.parent.type === 'function_signature_item') return {};
  if (leaf.type === 'field_identifier') return { kind: leaf.parent.type === 'field_expression' && isCalled(leaf.parent) ? 'call' : 'field' };
  return { kind: leaf.parent.type === 'scoped_identifier' ? 'path' : 'plain' };
};

const describeRust = (node) => {
  // Directly in the type: a function inside a method is an ordinary one.
  const isMember = node.type === 'function_item' && ['impl_item', 'trait_item'].includes(node.parent.parent?.type);
  if (!isMember) return { usedBy: ['plain', 'path'] };
  return { usedBy: child(node, 'parameters').children.some((c) => c.type === 'self_parameter') ? ['call', 'path'] : ['path'] };
};

const isUseByKind = (use, { usedBy }) => !use.kind || usedBy.includes(use.kind);

// ── Go ──

const folderOf = (file) => file.slice(0, file.lastIndexOf('/') + 1);
const DOT_IMPORT = /^\s*(import\s+)?\.\s+"/m;

// `db.Open`, or a plain `Open`. With a dot import a plain name may be another package's.
const describeGoUse = (leaf, text) => ({ isSelected: ['selector_expression', 'qualified_type'].includes(leaf.parent.type) && leaf.parent.children.at(-1) === leaf, isPromised: leaf.parent.type === 'method_elem', hasDotImport: DOT_IMPORT.test(text) });

// A package is a folder. Another one can only use its capitalized names, as `package.Name`.
const isGoUseOf = (use, definition) => {
  if (use.isSelected === undefined) return true;
  // A method that an interface asks for may be called through it.
  if (definition.isMethod) return folderOf(use.file) === folderOf(definition.file) && (use.isSelected || use.isPromised);
  if (folderOf(use.file) === folderOf(definition.file)) return !use.isSelected && !use.isPromised;
  return /^[A-Z]/.test(definition.name) && (use.isSelected || use.hasDotImport);
};

// ── Python ──

// Python's own library calls these on whatever it is given: files, requests and their headers.
const CALLED_BY_PYTHON = /^(read|readline|readlines|readinto|write|writelines|flush|close|seek|tell|truncate|fileno|isatty|readable|writable|seekable|info|get_all|get_full_url|has_header|get_header|add_unredirected_header)$/;

const isPythonMethod = (node) => node.type === 'function_definition' && node.parent.parent?.type === 'class_definition';

const describePythonUse = (leaf) => {
  const { parent } = leaf;
  if (parent.type === 'keyword_argument' && leaf.field === 'name') return { kind: 'keyword' };
  if (parent.type === 'attribute' && leaf.field === 'attribute') return { kind: 'attribute' };
  if (['function_definition', 'class_definition'].includes(parent.type) && leaf.field === 'name') return { kind: isPythonMethod(parent) || isPythonMethod(parent.parent) ? 'method' : 'definition' };
  return { kind: 'plain' };
};

// A method is called on something. Defined again elsewhere, it is likely part of a shared shape.
const isPythonUseOf = (use, definition) => isUseByKind(use, definition) || (Boolean(definition.isMethod) && use.kind === 'plain' && use.file === definition.file);

const describePython = (node) => (isPythonMethod(node) ? { isMethod: true, usedBy: ['attribute', 'method'] } : { usedBy: ['plain', 'attribute'] });

// ── Lua ──

const isLuaMember = (node) => child(node, 'name').type !== 'identifier';
// The keys of a table are often looked up later, as in `M[key]`.
const isLuaKey = ({ parent, field }) => (['dot_index_expression', 'method_index_expression'].includes(parent.type) && field !== 'table') || (parent.type === 'field' && field === 'name');
const describeLuaUse = (leaf) => ({ kind: isLuaKey(leaf) ? 'field' : 'plain' });

// A method of a Python class with a base class may override one a library calls.
const isInheritingMethod = (node) => node.type === 'function_definition' && node.parent.parent?.type === 'class_definition' && Boolean(child(node.parent.parent, 'superclasses'));

// How each language defines names.
//   types, defines   the nodes that define one
//   calledElsewhere  something outside the code may call it: trait and interface methods,
//                    decorated or annotated code, accessors, entry points
//   isPublic         code outside the repository could use it, if this is a library
//   isPrivate        only its own file can use it
//   isDynamic        methods are found by name alone, so defining a name again may be a use of it
//   describe         what tells a definition from others of its name
//   describeUse      what a use says about the definition it means; nothing in strings and configs
//   isUseOf          whether that use can mean that definition
export const RULES = {
  '.rs': {
    isPublic: (node, name, text) => isPub(node, text) || inside(node, (n) => n.type === 'trait_item' && isPub(n, text)),
    types: ['function_item', 'struct_item', 'enum_item', 'trait_item', 'const_item', 'static_item', 'type_item', 'macro_definition'],
    describe: describeRust,
    describeUse: describeRustUse,
    isUseOf: isUseByKind,
    // A leading underscore says the name is unused on purpose.
    calledElsewhere: (node, name, text) =>
      name === 'main' ||
      name.startsWith('_') ||
      inside(node, (n) => n.type === 'impl_item' && Boolean(child(n, 'trait'))) ||
      rustAttributes(node, text).some((attribute) => !HARMLESS_ATTRIBUTE.test(attribute)),
  },
  '.py': {
    isDynamic: true,
    isPublic: (node, name) => !name.startsWith('_') && !inside(node, (n) => n.type === 'function_definition'),
    types: ['function_definition', 'class_definition'],
    describe: describePython,
    describeUse: describePythonUse,
    isUseOf: isPythonUseOf,
    calledElsewhere: (node, name) => /^(__.*__|test_.*)$/.test(name) || (isPythonMethod(node) && CALLED_BY_PYTHON.test(name)) || node.parent.type === 'decorated_definition' || isInheritingMethod(node),
  },
  '.go': {
    isPublic: (_, name, text, file) => /^[A-Z]/.test(name) && !/(^|\/)internal\//.test(file) && !/^package main\b/m.test(text),
    types: ['function_declaration', 'method_declaration', 'type_spec'],
    describe: (node) => ({ isMethod: node.type === 'method_declaration' }),
    describeUse: describeGoUse,
    isUseOf: isGoUseOf,
    // An exported method may satisfy an interface of a library, such as error or http.Handler.
    calledElsewhere: (node, name) => ['main', 'init'].includes(name) || (node.type === 'method_declaration' && /^[A-Z]/.test(name)),
  },
  '.java': JAVA,
  '.lua': {
    isDynamic: true,
    isPrivate: (node) => node.children[0].type === 'local',
    describe: (node) => ({ usedBy: isLuaMember(node) ? ['field'] : ['plain'] }),
    describeUse: describeLuaUse,
    isUseOf: isUseByKind,
    isPublic: (node, name) => isLuaMember(node) && !name.startsWith('_'),
    types: ['function_declaration'],
    calledElsewhere: (_, name) => name.startsWith('__'),
  },
};
