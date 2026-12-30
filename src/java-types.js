// What the source tells about types: who extends whom, and which type a call is made on.

export const child = (node, field) => node?.children.find((c) => c.field === field);
const textOf = (node, text) => text.slice(node.start, node.end);

export const JAVA_TYPES = ['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration', 'annotation_type_declaration'];
export const ANONYMOUS = 'object_creation_expression';

const isType = (node) => JAVA_TYPES.includes(node.type) || (node.type === ANONYMOUS && node.children.some((c) => c.type === 'class_body'));
export const typeAround = (node) => (!node || isType(node) ? node : typeAround(node.parent));

// ── Who extends whom, by simple name. Types that share a name count as one ──

const COMMENT = /\/\*[\s\S]*?\*\/|\/\/.*$/gm;
const TYPE_HEADER = /\b(?:class|interface|enum|record)\s+([A-Za-z_]\w*)([^{;]*)\{/g;
const PARENTS = /\b(?:extends|implements)\b([\s\S]*?)(?=\bextends\b|\bimplements\b|\bpermits\b|$)/g;

const withoutNested = (text, nested) => (nested.test(text) ? withoutNested(text.replace(nested, ' '), nested) : text);
const plainHeader = (header) => withoutNested(withoutNested(header, /<[^<>]*>/), /\([^()]*\)/);

// Read with patterns rather than parsed, as this needs every file of the repository.
export const readJavaTypes = (text) =>
  [...text.replace(COMMENT, ' ').matchAll(TYPE_HEADER)].map(([, name, header]) => ({
    name,
    parents: [...plainHeader(header).matchAll(PARENTS)].flatMap(([, list]) => list.split(',').map((parent) => parent.trim().split('.').at(-1).trim())).filter(Boolean),
  }));

const WITHOUT_METHODS = ['Object', 'Record', 'Enum', 'Serializable', 'Cloneable', 'RandomAccess', 'EventListener'];
// Java's own types that extend nothing, so that being one makes a type nothing else.
const WITHOUT_PARENTS = [...WITHOUT_METHODS, 'Runnable', 'Callable', 'Comparable', 'Comparator', 'Iterable', 'AutoCloseable', 'Supplier', 'Consumer', 'Function', 'Predicate'];

export const createHierarchy = (types) => {
  const parents = new Map();
  types.forEach((type) => parents.set(type.name, new Set([...(parents.get(type.name) ?? []), ...type.parents])));
  // A Set grows while it is walked, so this reaches every ancestor.
  const reach = (name, next) => {
    const found = new Set([name]);
    for (const one of found) next(one).forEach((other) => found.add(other));
    return found;
  };
  const ancestors = new Map([...parents.keys()].map((name) => [name, reach(name, (one) => parents.get(one) ?? [])]));
  const families = new Map();
  ancestors.forEach((all, name) => all.forEach((ancestor) => families.set(ancestor, [...(families.get(ancestor) ?? []), name])));
  const hasForeign = (name, known) => [...(ancestors.get(name) ?? [])].some((one) => !parents.has(one) && !known.includes(one));
  return {
    // A library may know the type as something its own parents make it.
    mayOverrideLibrary: (name) => !name || hasForeign(name, WITHOUT_METHODS),
    // Whether a call on `receiver` can end up in `owner`: some type has to be both.
    isRelated: (receiver, owner) =>
      receiver === owner || (families.get(owner) ?? []).some((name) => ancestors.get(name).has(receiver) || (!parents.has(receiver) && hasForeign(name, WITHOUT_PARENTS))),
  };
};

// ── The type a variable was declared with ──

const SCOPES = [
  'program', 'class_body', 'interface_body', 'enum_body', 'annotation_type_body', 'record_declaration', 'method_declaration', 'constructor_declaration', 'compact_constructor_declaration', 'lambda_expression',
  'block', 'constructor_body', 'for_statement', 'enhanced_for_statement', 'try_with_resources_statement', 'catch_clause', 'switch_rule', 'switch_block_statement_group',
];
const scopeOf = (node) => (SCOPES.includes(node.type) ? node : scopeOf(node.parent));

const isTypeParameter = (name, node, text) =>
  Boolean(node) && (node.children.some((c) => c.type === 'type_parameters' && new RegExp(`\\b${name}\\b`).test(textOf(c, text))) || isTypeParameter(name, node.parent, text));

// The simple name, or null when it says nothing: arrays, `var` and type parameters.
const TYPE_NAMES = {
  type_identifier: (node, text) => {
    const name = textOf(node, text);
    return name === 'var' || isTypeParameter(name, node, text) ? null : name;
  },
  generic_type: (node, text) => typeName(node.children[0], text),
  scoped_type_identifier: (node, text) => typeName(node.children.at(-1), text),
  annotated_type: (node, text) => typeName(node.children.at(-1), text),
  catch_type: (node, text) => (node.children.length === 1 ? typeName(node.children[0], text) : null),
};
const typeName = (node, text) => TYPE_NAMES[node?.type]?.(node, text) ?? null;

const declaredType = (declarator, text) => {
  if (child(declarator, 'dimensions')) return null;
  const value = child(declarator, 'value');
  return typeName(child(declarator.parent, 'type'), text) ?? (value?.type === ANONYMOUS ? typeName(child(value, 'type'), text) : null);
};

const named = (node, type) => [{ name: child(node, 'name'), type, scope: scopeOf(node) }];
const pattern = (node, text) => {
  const name = node.children.findLast((c) => c.type === 'identifier');
  return [{ name, type: typeName(node.children[0], text), scope: scopeOf(node) }];
};

// What each kind of node declares.
const DECLARES = {
  variable_declarator: (node, text) => named(node, declaredType(node, text)),
  formal_parameter: (node, text) => named(node, child(node, 'dimensions') ? null : typeName(child(node, 'type'), text)),
  resource: (node, text) => named(node, typeName(child(node, 'type'), text)),
  enhanced_for_statement: (node, text) => named(node, typeName(child(node, 'type'), text)),
  catch_formal_parameter: (node, text) => named(node, typeName(node.children.find((c) => c.type === 'catch_type'), text)),
  instanceof_expression: (node, text) => named(node, typeName(child(node, 'right'), text)),
  type_pattern: pattern,
  record_pattern_component: pattern,
  lambda_expression: (node) => {
    const parameters = child(node, 'parameters');
    const names = parameters.type === 'identifier' ? [parameters] : parameters.children.filter((c) => parameters.type === 'inferred_parameters' && c.type === 'identifier');
    return names.map((name) => ({ name, type: null, scope: node }));
  },
};

const collectDeclarations = (node, text) => [...(DECLARES[node.type]?.(node, text) ?? []).filter((d) => d.name), ...node.children.flatMap((c) => collectDeclarations(c, text))];

const rootOf = (node) => (node.parent ? rootOf(node.parent) : node);
const declarationsByFile = new WeakMap();
const declarationsIn = (node, text) => {
  const root = rootOf(node);
  if (!declarationsByFile.has(root)) declarationsByFile.set(root, Map.groupBy(collectDeclarations(root, text), (d) => textOf(d.name, text)));
  return declarationsByFile.get(root);
};

const UNKNOWN = null;
const known = (types) => (types.length > 0 && types.every(Boolean) ? types : UNKNOWN);

const hasParent = (type) => type.type === ANONYMOUS || type.children.some((c) => ['superclass', 'super_interfaces', 'extends_interfaces'].includes(c.type));
// A type in between may inherit a field of the same name that is seen first.
const crossesHeir = (node, scope) => node !== scope && ((isType(node) && hasParent(node)) || crossesHeir(node.parent, scope));

// The innermost declarations around the node, or undefined when the file has none.
const typesOfVariable = (node, name, text) => {
  const around = (declarationsIn(node, text).get(name) ?? []).filter(({ scope }) => scope.start <= node.start && scope.end >= node.end);
  if (around.length === 0) return undefined;
  const innermost = around.reduce((best, { scope }) => (scope.start > best.start ? scope : best), around[0].scope);
  return crossesHeir(node, innermost) ? UNKNOWN : known(around.filter(({ scope }) => scope === innermost).map((d) => d.type));
};

// ── The types a call may be made on ──

export const nameOfType = (type, text) => (type.type === ANONYMOUS ? typeName(child(type, 'type'), text) : textOf(child(type, 'name'), text));

// `Shape` is a type; `shape` and `SHAPE` may be fields that were inherited.
const TYPE_LIKE = /^[A-Z](?=\w*[a-z])\w*$/;
const asType = (name) => (TYPE_LIKE.test(name) ? [name] : UNKNOWN);

const typesOfField = (node, text) => {
  const name = textOf(child(node, 'field'), text);
  if (child(node, 'object').type !== 'this') return asType(name);
  const body = child(typeAround(node), 'body');
  const declared = (declarationsIn(node, text).get(name) ?? []).filter(({ scope }) => scope === body);
  return known(declared.map((d) => d.type));
};

const ownType = (node, text) => {
  const type = typeAround(node);
  return type ? known([nameOfType(type, text)]) : UNKNOWN;
};

const RECEIVERS = {
  this: ownType,
  super: ownType,
  identifier: (node, text) => {
    const name = textOf(node, text);
    const types = typesOfVariable(node, name, text);
    return types === undefined ? asType(name) : types;
  },
  type_identifier: (node, text) => known([typeName(node, text)]),
  generic_type: (node, text) => known([typeName(node, text)]),
  field_access: typesOfField,
  parenthesized_expression: (node, text) => typesOf(node.children[1], text),
  cast_expression: (node, text) => known([typeName(child(node, 'type'), text)]),
  [ANONYMOUS]: (node, text) => known([typeName(child(node, 'type'), text)]),
  string_literal: () => ['String'],
};
const typesOf = (node, text) => RECEIVERS[node.type]?.(node, text) ?? UNKNOWN;

const STATIC_IMPORT = /^\s*import\s+static\s+[\w.]*?(\w+)\s*\.\s*(\w+|\*)\s*;/gm;

// A plain `run()` belongs to a type around it, or to one it was statically imported from.
const typesAround = (node, name, text) => {
  const names = [];
  for (let type = typeAround(node); type; type = typeAround(type.parent)) names.push(nameOfType(type, text));
  const imported = [...text.matchAll(STATIC_IMPORT)].filter(([, , member]) => member === '*' || member === name).map(([, owner]) => owner);
  return known([...names, ...imported]);
};

export const receiversOf = (leaf, text) => {
  if (leaf.parent.type === 'method_reference') return typesOf(leaf.parent.children[0], text);
  const object = child(leaf.parent, 'object');
  return object ? typesOf(object, text) : typesAround(leaf, textOf(leaf, text), text);
};
