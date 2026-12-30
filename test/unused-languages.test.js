import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findUnused } from '../src/unused.js';

let repo;
beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'entiendo-unused-'));
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

// The names found: `name` for unused, `name (tests)` for used by tests only.
const unusedIn = async (files, settings) => {
  Object.entries({ ...files, ...(settings && { '.entiendo.json': JSON.stringify({ unused: settings }) }) }).forEach(([name, text]) => {
    mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    writeFileSync(path.join(repo, name), text);
  });
  const report = await findUnused(repo);
  assert.deepEqual(report.errors, []);
  return report.findings.map((f) => f.details.split(' ')[0] + (f.rule === 'Only used by tests' ? ' (tests)' : '')).sort();
};

test('a comment that names code is no use of it, in any language', async () => {
  const files = {
    'main.go': 'package main\n\n// goDead does nothing.\nfunc goDead() {}\n\nfunc main() {}\n',
    'main.rs': '/// rust_dead does nothing.\nfn rust_dead() {}\nfn main() {}\n',
    'app.py': '# python_dead does nothing\ndef python_dead(): pass\n',
    'app.lua': '-- lua_dead does nothing\nlocal function lua_dead() end\n',
    'App.java': '/** See {@link #javaDead}. */ class App { void javaDead() { } public static void main(String[] args) { } }\n',
  };
  assert.deepEqual(await unusedIn(files), ['goDead', 'javaDead', 'lua_dead', 'python_dead', 'rust_dead']);
});

test('prose in Markdown and messages is no use, code in them is', async () => {
  const files = {
    'main.go': 'package main\n\nfunc process() {}\nfunc report() {}\nfunc documented() {}\nfunc main() { println("cannot process the report") }\n',
    'README.md': 'We process every report. Call `documented()`.\n',
  };
  assert.deepEqual(await unusedIn(files), ['process', 'report']);
});

test('Go: a name belongs to its package', async () => {
  const files = {
    'go.mod': 'module x.io/app\n',
    'main.go': 'package main\n\nimport "x.io/app/db"\n\nfunc main() { db.Open(); helper() }\nfunc helper() {}\n',
    'db/db.go': 'package db\n\nfunc Open() {}\nfunc Close() {}\nfunc helper() {}\n',
    'other/other.go': 'package other\n\ntype t struct{}\n\nfunc (t) Close() {}\n\nfunc init() { var x t; x.Close() }\n',
    'link.go': 'package main\n\n//go:linkname linked runtime.linked\nfunc linked()\n',
  };
  // db.Close stays: without types, x.Close() could be it.
  assert.deepEqual(await unusedIn(files), ['helper']);
});

test('Rust: test modules only test, and raw names are names', async () => {
  const files = {
    'main.rs': 'fn r#async() {}\nfn tested() {}\nfn _kept() {}\nfn main() { r#async() }\n#[cfg(test)]\nmod tests {\n    const LONELY: u8 = 1;\n    #[test]\n    fn works() { super::tested() }\n}\n',
  };
  assert.deepEqual(await unusedIn(files), ['tested (tests)']);
});

test('Python: names in f-strings and __all__ are used', async () => {
  const files = { 'app.py': '__all__ = ["exported"]\ndef exported(): return f"a b { shown() }"\ndef shown(): pass\ndef hidden(): pass\n' };
  assert.deepEqual(await unusedIn(files), ['hidden']);
});

test('Java: a method is only used by calls that fit it', async () => {
  const files = {
    'App.java': `class App {
  public static void main(String[] args) { int process = 1; new Other().run(process); new App().go(1, 2); names.forEach(App::shown); }
  void process() { }
  private void run(int a) { }
  void go(int a) { }
  void go(int a, int... more) { }
  static void shown(String a) { }
}\n`,
    'Other.java': 'class Other { void run(int a) { } }\n',
  };
  assert.deepEqual(await unusedIn(files), ['go', 'process', 'run']);
});

test('Java: only accessors a library could reach are left alone', async () => {
  const members = 'public int getSeen() { return 1; } int getHidden() { return 1; } public static int getShared() { return 1; }';
  assert.deepEqual(await unusedIn({ 'App.java': `class App implements java.io.Serializable { ${members} public static void main(String[] args) { } }\n` }), ['getHidden', 'getShared']);
});

const LIBRARY = {
  'src/main/java/Api.java': 'public class Api {\n  public void nobody() { }\n  public void onlyTests() { inner(1); }\n  void helper() { }\n  void inner(int a) { }\n}\n',
  'src/test/java/ApiTest.java': 'class ApiTest { void t() { new Api().onlyTests(); new Api().helper(); } }\n',
};

test('public code: a library may offer it, an application should use it', async () => {
  assert.deepEqual(await unusedIn(LIBRARY), ['helper (tests)', 'nobody']);
  assert.deepEqual(await unusedIn(LIBRARY, { library: true }), ['helper (tests)']);
  assert.deepEqual(await unusedIn(LIBRARY, { library: false }), ['Api (tests)', 'nobody']);
});

test('what a public method calls is used, though nothing here calls the method', async () => {
  const code = 'pub struct A(B);\npub struct B;\nimpl A { pub fn into_path(self) { self.0.into_path() } }\nimpl B { fn into_path(self) {} }\nfn main() { A(B); }\n';
  assert.deepEqual(await unusedIn({ 'main.rs': code }, { library: true }), []);
});

test('Java: a call is only a use where the receiver can be of that type', async () => {
  const dead = (name, header = '') => `class ${name} ${header} { void go() { } }\n`;
  const files = {
    'Field.java': dead('Field'), 'Local.java': dead('Local'), 'Other.java': dead('Other'),
    'Base.java': 'class Base { void go() { } }\n', 'Heir.java': 'class Heir extends Base { }\n',
    'Shape.java': 'interface Shape { void draw(); }\n', 'Round.java': 'class Round { public void draw() { } }\n', 'Ball.java': 'class Ball extends Round implements Shape { }\n',
    'Square.java': 'class Square { public void draw() { } }\n',
    'App.java': `class App {
  private Field item;
  public static void main(String[] args) { new App().run(new Heir(), new Ball(), new Other(), new Square()); }
  void run(Heir heir, Shape shape, Other other, Square square) {
    this.item.go();
    { Local item = new Local(); item.go(); }
    heir.go();
    shape.draw();
  }
}\n`,
  };
  // Heir has Base's go(); Ball makes Round's draw() a Shape's. Other and Square are never called.
  assert.deepEqual(await unusedIn(files), ['draw', 'go']);
});

test('Java: methods of one name that call each other count only when one is called from outside', async () => {
  const chain = (start) => ({
    'A.java': 'class A { void go(B b) { b.go(null); } }\n',
    'B.java': 'class B { void go(C c) { c.go(null); } }\n',
    'C.java': 'class C { void go(A a) { a.go(null); } }\n',
    'App.java': `class App { A a; B b; C c; public static void main(String[] args) { ${start} } }\n`,
  });
  assert.deepEqual(await unusedIn(chain('')), ['go', 'go', 'go']);
  assert.deepEqual(await unusedIn(chain('new B().go(null);')), []);
});

test('Java: a receiver of unknown type may be any', async () => {
  const uses = ['var x = find(); x.go();', 'list.forEach(x -> x.go());', 'find().go();', 'inherited.go();', 'for (var x : list) x.go();', 'array[0].go();'];
  for (const use of uses) {
    assert.deepEqual(await unusedIn({ 'Item.java': 'class Item { void go() { } }\n', 'App.java': `class App extends Lib { public static void main(String[] args) { ${use} new Item(); } }\n` }), [], use);
  }
  const generic = 'class App<T extends Item> { T x; void run() { x.go(); } public static void main(String[] args) { new App().run(); } }\n';
  assert.deepEqual(await unusedIn({ 'App.java': generic }), []);
});

test('Java: what a method reference is made on is used too', async () => {
  const files = {
    'Made.java': 'class Made { Made(String a) { } }\n',
    'App.java': 'class App { private static final Made KEPT = null; public static void main(String[] args) { list.map(Made::new).map(KEPT::toString); } }\n',
  };
  assert.deepEqual(await unusedIn(files), []);
});

test('Java: a public method may override a library only through a parent from outside', async () => {
  const files = {
    'Port.java': 'interface Port { void send(); }\n',
    'Mail.java': 'public class Mail implements Port { public void send() { } public void forgotten() { } }\n',
    'Task.java': 'public class Task extends LibraryTask { public void hook() { } }\n',
    'Job.java': 'public class Job implements Runnable { public void run() { } }\n',
    'App.java': 'class App { public static void main(String[] args) { Port port = new Mail(); port.send(); start(new Task(), new Job()); } }\n',
  };
  assert.deepEqual(await unusedIn(files), ['forgotten']);
});

test('Java: a type that hands itself to a runner has its public methods called', async () => {
  const bench = (main) => `public class Bench { public void timeIt() { } void helper() { } public static void main(String[] args) { ${main} } }\n`;
  assert.deepEqual(await unusedIn({ 'Bench.java': bench('Runner.run(Bench.class, args);') }), ['helper']);
  assert.deepEqual(await unusedIn({ 'Bench.java': bench('LogManager.getLogger(Bench.class).info("");') }), ['helper', 'timeIt']);
});

test('methods, functions and fields of one name are told apart', async () => {
  const files = {
    'main.rs': 'struct A { size: u8 }\nimpl A {\n    fn size(&self) -> u8 { self.size }\n    fn used(&self) -> u8 { fn inner() -> u8 { 1 }\n inner() }\n}\nfn main() { A { size: 1 }.used(); }\n',
    'app.py': 'class A:\n    def label(self): pass\n    def read(self): pass\ndef title(): pass\nprint(A(), dict(title=1, label=2))\n',
    'a.lua': 'local function open() end\nlocal function shut() end\nshut()\n',
    'b.lua': 'local open = 1\nprint(open, io.open)\n',
    'main.go': 'package main\n\ntype t struct{}\n\nfunc (t) step() {}\nfunc (t) asked() {}\n\ntype asker interface{ asked() }\n\nfunc main() { step := 1; println(step); var _ asker = t{} }\n',
  };
  assert.deepEqual(await unusedIn(files), ['label', 'open', 'size', 'step', 'title']);
});

test('settings can name what a framework calls', async () => {
  const code = 'def handle_open(): pass\ndef other(): pass\n';
  assert.deepEqual(await unusedIn({ 'app.py': code }, { calledByName: ['handle_*'] }), ['other']);
});
