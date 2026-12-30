import { ANONYMOUS, child, createHierarchy, JAVA_TYPES, readJavaTypes, receiversOf, typeAround } from './java-types.js';

const inside = (node, test) => Boolean(node.parent) && (test(node.parent) || inside(node.parent, test));
const nodeText = (node, text) => text.slice(node.start, node.end);

const modifiersOf = (node) => node.children.find((c) => c.type === 'modifiers')?.children ?? [];
const hasModifier = (node, modifier) => modifiersOf(node).some((c) => c.type === modifier);

// Notes to the compiler or the reader: they don't make a framework call the code.
const HARMLESS_ANNOTATION = /^(Deprecated|SuppressWarnings|SuppressFBWarnings|SafeVarargs|FunctionalInterface|Nullable|NonNull|Nonnull|NotNull|CheckForNull|CheckReturnValue|VisibleForTesting|Documented|Inherited|Retention|Target)$/;

const annotated = (node, text) =>
  modifiersOf(node)
    .filter((c) => ['annotation', 'marker_annotation'].includes(c.type))
    .map((c) => child(c, 'name'))
    .some((name) => !HARMLESS_ANNOTATION.test(text.slice(name.start, name.end).split('.').at(-1)));

// Java itself calls these.
const CALLED_BY_JAVA = /^(main|premain|agentmain|finalize|toString|hashCode|equals|clone|readObject|writeObject|readObjectNoData|readResolve|writeReplace|serialVersionUID|serialPersistentFields)$/;

// Members of an interface are public without saying so.
const isPublicMember = (node) => ['public', 'protected'].some((modifier) => hasModifier(node, modifier)) || typeAround(node.parent)?.type === 'interface_declaration';

const isMain = (node, text) => node.type === 'method_declaration' && nodeText(child(node, 'name'), text) === 'main';
const mainOf = (type, text) => child(type, 'body')?.children.find((c) => isMain(c, text));

// `Runner.run(Own.class, args)` in a type's own main hands its public methods to the runner.
const handsItselfOver = (type, text) => {
  const main = type && JAVA_TYPES.includes(type.type) ? mainOf(type, text) : null;
  return Boolean(main) && new RegExp(`[(,]\\s*${nodeText(child(type, 'name'), text)}\\.class\\b`).test(nodeText(main, text).replace(/\bgetLogger\s*\([^)]*\)/g, ''));
};

// Lombok, JPA and the like reach the fields of a type they annotate.
const isManagedField = (node, text) => inside(node, (n) => JAVA_TYPES.includes(n.type) && annotated(n, text));

// Templates, JSON libraries and the like call these by the name of the property.
const isAccessor = (node, name) => /^(get|set|is)[A-Z]/.test(name) && isPublicMember(node) && !hasModifier(node, 'static');

const calledByJava = (node, name, text) => {
  if (CALLED_BY_JAVA.test(name) || annotated(node, text)) return true;
  if (node.type === 'variable_declarator') return annotated(node.parent, text) || isManagedField(node, text);
  if (JAVA_TYPES.includes(node.type)) return Boolean(mainOf(node, text));
  return isAccessor(node, name) || (isPublicMember(node) && handsItselfOver(typeAround(node.parent), text));
};

const isPrivateField = (node) => node.type === 'variable_declarator' && node.parent.type === 'field_declaration' && hasModifier(node.parent, 'private');

const isPublicJava = (node) => {
  if (!isPublicMember(node.type === 'variable_declarator' ? node.parent : node)) return false;
  const type = typeAround(node.parent);
  return !type || (type.type !== ANONYMOUS && isPublicJava(type));
};

const describeJava = (node, text) => {
  if (node.type !== 'method_declaration') return { kind: 'name' };
  const parameters = child(node, 'parameters').children.filter((c) => ['formal_parameter', 'spread_parameter'].includes(c.type));
  const isOpen = parameters.at(-1)?.type === 'spread_parameter';
  const owner = typeAround(node.parent);
  const type = !owner || owner.type === ANONYMOUS ? null : nodeText(child(owner, 'name'), text);
  return { kind: 'method', mayOverride: isPublicMember(node) && !hasModifier(node, 'static'), type, least: parameters.length - (isOpen ? 1 : 0), most: isOpen ? Infinity : parameters.length };
};

const argumentCount = (call) => child(call, 'arguments').children.filter((c) => !['(', ')', ','].includes(c.type) && !c.type.includes('comment')).length;

const describeJavaUse = (leaf, text) => {
  // In `Shape::area` only what comes last is the method.
  if (leaf.parent.type === 'method_reference' && leaf.parent.children.at(-1) === leaf) return { kind: 'reference', receivers: receiversOf(leaf, text) };
  if (leaf.parent.type !== 'method_invocation' || leaf.field !== 'name') return { kind: 'name' };
  return { kind: 'method', count: argumentCount(leaf.parent), receivers: receiversOf(leaf, text) };
};

const fits = ({ count }, { least, most }) => count === undefined || (count >= least && count <= most);

const isOnType = ({ receivers }, { type, isPrivate }, hierarchy) => {
  if (!receivers || !type) return true;
  return isPrivate ? receivers.includes(type) : receivers.some((receiver) => hierarchy.isRelated(receiver, type));
};

// `run` the variable is no use of `run()` the method, nor is `run(1)`, nor `other.run()`
// when `other` can't be of the method's type.
const isJavaUseOf = (use, definition, hierarchy) => {
  if (!use.kind) return true;
  if ((use.kind === 'name') !== (definition.kind === 'name')) return false;
  return use.kind === 'name' || (fits(use, definition) && isOnType(use, definition, hierarchy));
};

export const JAVA = {
  types: ['method_declaration', ...JAVA_TYPES],
  defines: isPrivateField,
  calledElsewhere: calledByJava,
  isPublic: isPublicJava,
  // Only the file itself can use these, so the same name in another file is no use.
  isPrivate: (node) => isPrivateField(node) || hasModifier(node, 'private'),
  describe: describeJava,
  describeUse: describeJavaUse,
  isUseOf: isJavaUseOf,
  readTypes: readJavaTypes,
  createHierarchy,
  // Overriding a library's method takes no @Override, only a parent from that library.
  mayOverride: ({ mayOverride, type }, hierarchy) => Boolean(mayOverride) && hierarchy.mayOverrideLibrary(type),
};
