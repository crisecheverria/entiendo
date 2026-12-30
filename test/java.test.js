import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyzeSource } from '../src/analyze.js';
import { findUnused } from '../src/unused.js';

let repo;
beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'entiendo-java-'));
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const unusedIn = async (files) => {
  Object.entries(files).forEach(([name, text]) => writeFileSync(path.join(repo, name), text));
  const report = await findUnused(repo);
  assert.deepEqual(report.errors, []);
  return report.findings.map((f) => f.details.split(' ')[0]).sort();
};

const app = (members) => `class App {\n  public static void main(String[] args) { }\n${members}\n}\n`;

test('private members count as used only in their own file, not in comments or by themselves', async () => {
  const members = `
  private static final int DEAD = 1;
  private int kept = 1, dropped;
  private int recursive(int n) { return recursive(n - 1); }
  private void shared() { }
  /** See {@link #documented}. */
  private void documented() { }
  private int getDead() { return 1; }
  @SuppressWarnings("unused") private void silenced() { }
  int total() { return kept; }`;
  const other = 'class Other { void shared() { } public static void main(String[] args) { new App().total(); new Other().shared(); } }\n';
  assert.deepEqual(await unusedIn({ 'App.java': app(members), 'Other.java': other }), ['DEAD', 'documented', 'dropped', 'getDead', 'recursive', 'shared', 'silenced']);
});

test('what serialization, frameworks and reflection use is left alone', async () => {
  const members = `
  private static final long serialVersionUID = 1L;
  private void readObject(java.io.ObjectInputStream in) { }
  private Object readResolve() { return this; }
  @Inject private Object injected;
  @PostConstruct private void started() { }
  private void byName() { }
  @Data static class Row { private int column; }
  Object row() { return new Row(); }
  static class Task implements Runnable { public void run() { } }
  Object task = new Object() { public void anonymousHook() { } };`;
  assert.deepEqual(await unusedIn({ 'App.java': app(members), 'config.xml': '<bean init-method="byName"/><x>row Task</x>' }), []);
});

test('a type only its own code mentions is unused, and is reported once', async () => {
  const files = {
    'App.java': app(''),
    'Dead.java': 'public class Dead {\n  private int size;\n  public Dead(int size) { }\n  static final Object LOG = log(Dead.class);\n  void leftover() { }\n}\n',
    'Marker.java': '@Retention(RUNTIME) @interface Marker { }\n',
  };
  assert.deepEqual(await unusedIn(files), ['Dead', 'Marker']);
});

test('overloads nothing calls are all unused', async () => {
  assert.deepEqual(await unusedIn({ 'App.java': app('  void twice(int a) { }\n  void twice(String a) { }') }), ['twice', 'twice']);
});

const MODERN = {
  'module imports': 'import module java.base;\nclass T { }',
  'code before super': 'class T extends A { T(int a) { if (a < 0) throw new E(); super(a); } }',
  'several unnamed patterns': 'class T { int f(Object o) { return switch (o) { case A _, B _ -> 1; default -> 0; }; } }',
  'qualified record patterns': 'class T { int f(Object o) { return switch (o) { case S.A(S.B(var x), int _) when x > 1 -> x; default -> 0; }; } }',
  'classes without a declaration': 'void main() { }',
};

for (const [what, code] of Object.entries(MODERN)) {
  test(`reads ${what}`, async () => {
    assert.equal((await analyzeSource(code, 'T.java')).error, undefined);
  });
}

test('the same logic measures the same in Java and JavaScript', async () => {
  const body = 'if (a > 1 && b > 2) { for (;;) { if (c) { g(); } else if (d) { h(); } else { i(); } } } switch (a) { case 1: return 1; case 2: return 2; default: return c ? 1 : 0; }';
  const metrics = async (code, file) => {
    const [{ complexity, cognitive, maxDepth, bumps, params }] = (await analyzeSource(code, file)).functions;
    return { complexity, cognitive, maxDepth, bumps, params };
  };
  assert.deepEqual(await metrics(`class T { int f(int a, int b, boolean c, boolean d) { ${body} } }`, 'T.java'), await metrics(`function f(a, b, c, d) { ${body} }`, 't.js'));
});
