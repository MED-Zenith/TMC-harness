/**
 * Evaluation task set for the LLM -> TMC compact DSL -> real code pipeline.
 *
 * Every task is verified by *executing* the generated file, not by inspecting
 * it. That is the only ground truth that does not depend on our own opinion of
 * what the code should look like.
 *
 * The tasks deliberately cover the "mechanical" domain the project targets:
 * guards, validation, small transformations, simple aggregates. If TMC cannot
 * express this class of code, the token-minimisation premise does not hold.
 */

export type EvalLang = 'python' | 'typescript';

export interface EvalTask {
  id: string;
  lang: EvalLang;
  /** Natural-language task exactly as the model will see it. */
  task: string;
  /** File name we expect the model to create (keeps verification deterministic). */
  file: string;
  /** Appended to the generated file; must run clean and print nothing. */
  verify: string;
}

const PY = (asserts: string): string => `${asserts}\nprint("OK")\n`;

export const EVAL_TASKS: EvalTask[] = [
  {
    id: 'py_is_adult',
    lang: 'python',
    task: 'Create a file named is_adult.py containing a function is_adult(age) that returns True when age >= 18, otherwise False.',
    file: 'is_adult.py',
    verify: PY(
      'assert is_adult(21) is True\n' +
        'assert is_adult(18) is True\n' +
        'assert is_adult(17) is False\n' +
        'assert is_adult(0) is False',
    ),
  },
  {
    id: 'py_greet',
    lang: 'python',
    task: 'Create a file named greet.py containing a function greet(name) that returns the string "Hello, " + name + "!".',
    file: 'greet.py',
    verify: PY(
      'assert greet("Ada") == "Hello, Ada!", greet("Ada")\n' +
        'assert greet("") == "Hello, !", greet("")',
    ),
  },
  {
    id: 'py_total',
    lang: 'python',
    task: 'Create a file named total.py containing a function total(numbers) that returns the sum of every number in the list. An empty list returns 0.',
    file: 'total.py',
    verify: PY(
      'assert total([1, 2, 3]) == 6, total([1, 2, 3])\n' +
        'assert total([]) == 0\n' +
        'assert total([-5, 5]) == 0',
    ),
  },
  {
    id: 'py_clamp',
    lang: 'python',
    task: 'Create a file named clamp.py containing a function clamp(value, lo, hi) that returns value if lo <= value <= hi, otherwise returns lo when value < lo, otherwise returns hi.',
    file: 'clamp.py',
    verify: PY(
      'assert clamp(5, 0, 10) == 5\n' +
        'assert clamp(-3, 0, 10) == 0\n' +
        'assert clamp(99, 0, 10) == 10',
    ),
  },
  {
    id: 'ts_add',
    lang: 'typescript',
    task: 'Create a file named add.ts containing an exported function add(a, b) that returns a + b.',
    file: 'add.ts',
    verify:
      'function _assert(cond: boolean, msg: string): void { if (!cond) throw new Error(msg); }\n' +
      '_assert(add(2, 3) === 5, "add(2,3)");' +
      '_assert(add(-1, 1) === 0, "add(-1,1)");' +
      'console.log("OK");\n',
  },
  {
    id: 'ts_is_positive',
    lang: 'typescript',
    task: 'Create a file named is_positive.ts containing an exported function isPositive(n) that returns true when n > 0, otherwise false.',
    file: 'is_positive.ts',
    verify:
      'function _assert(cond: boolean, msg: string): void { if (!cond) throw new Error(msg); }\n' +
      '_assert(isPositive(1) === true, "1 > 0");\n' +
      '_assert(isPositive(0) === false, "0 not > 0");\n' +
      '_assert(isPositive(-3) === false, "-3 not > 0");\n' +
      'console.log("OK");\n',
  },
  {
    id: 'ts_get_initials',
    lang: 'typescript',
    task: 'Create a file named get_initials.ts containing an exported function getInitials(name) that returns the first character of each space-separated word, uppercased and joined with no separator. For example "ada lovelace" returns "AL".',
    file: 'get_initials.ts',
    verify:
      'function _assert(cond: boolean, msg: string): void { if (!cond) throw new Error(msg); }\n' +
      '_assert(getInitials("ada lovelace") === "AL", getInitials("ada lovelace"));\n' +
      '_assert(getInitials("grace") === "G", getInitials("grace"));\n' +
      'console.log("OK");\n',
  },
  {
    id: 'ts_slugify',
    lang: 'typescript',
    task: 'Create a file named slugify.ts containing an exported function slugify(text) that returns text lowercased with every space replaced by a dash.',
    file: 'slugify.ts',
    verify:
      'function _assert(cond: boolean, msg: string): void { if (!cond) throw new Error(msg); }\n' +
      '_assert(slugify("Hello World") === "hello-world", slugify("Hello World"));\n' +
      '_assert(slugify("A B C") === "a-b-c", slugify("A B C"));\n' +
      'console.log("OK");\n',
  },
];

/**
 * "Scale" suite: repetitive, boilerplate-heavy work.
 *
 * The token-minimisation premise only holds where the target language carries
 * boilerplate the DSL can omit (`export`, braces, type annotations, repeated
 * signatures). These tasks exist to find out whether that class is big enough
 * to matter, so the suite deliberately sits outside the "one small function"
 * shape of EVAL_TASKS.
 */
export const SCALE_TASKS: EvalTask[] = [
  {
    id: 'scale_py_validators',
    lang: 'python',
    task:
      'Create a file named validators.py with four functions. ' +
      'is_email(v) returns True if "@" is in v, otherwise False. ' +
      'is_phone(v) returns True if v has exactly 10 characters, otherwise False. ' +
      'is_zip(v) returns True if v has exactly 5 characters, otherwise False. ' +
      'is_even(n) returns True if n % 2 == 0, otherwise False.',
    file: 'validators.py',
    verify: PY(
      'assert is_email("a@b") is True\n' +
        'assert is_email("ab") is False\n' +
        'assert is_phone("0123456789") is True\n' +
        'assert is_phone("012345678") is False\n' +
        'assert is_zip("12345") is True\n' +
        'assert is_zip("1234") is False\n' +
        'assert is_even(4) is True\n' +
        'assert is_even(5) is False',
    ),
  },
  {
    id: 'scale_ts_config',
    lang: 'typescript',
    task:
      'Create a file named config.ts with an exported interface ServerConfig having ' +
      'host: string, port: number, timeoutMs: number, retries: number, secure: boolean, ' +
      'userAgent: string, keepAlive: boolean, maxBodyBytes: number. ' +
      'Also an exported function defaultPort(c) that returns c.port if c.port > 0, otherwise 8080.',
    file: 'config.ts',
    verify:
      'function _assert(cond: boolean, msg: string): void { if (!cond) throw new Error(msg); }\n' +
      'const c: any = { host: "h", port: 0, timeoutMs: 1, retries: 1, secure: true, userAgent: "ua", keepAlive: false, maxBodyBytes: 10 };\n' +
      '_assert(defaultPort(c) === 8080, "fallback port");\n' +
      '_assert(defaultPort({ port: 3000 }) === 3000, "explicit port");\n' +
      'console.log("OK");\n',
  },
  {
    id: 'scale_py_crud_ops',
    lang: 'python',
    task:
      'Create a file named ops.py with four functions. ' +
      'op_add(a, b) returns a + b. ' +
      'op_sub(a, b) returns a - b. ' +
      'op_mul(a, b) returns a * b. ' +
      'op_div(a, b) returns a / b if b != 0, otherwise 0.',
    file: 'ops.py',
    verify: PY(
      'assert op_add(2, 3) == 5\n' +
        'assert op_sub(5, 3) == 2\n' +
        'assert op_mul(4, 3) == 12\n' +
        'assert op_div(6, 3) == 2\n' +
        'assert op_div(1, 0) == 0',
    ),
  },
];

/**
 * Guard / validation suite.
 *
 * This is the shape the project is actually aimed at: repetitive, mechanical
 * code where every function has the same structure. If compact opcodes cannot
 * win here, they cannot win anywhere.
 */
export const GUARD_TASKS: EvalTask[] = [
  {
    id: 'py_validate_port',
    lang: 'python',
    task: 'Create a file named validate_port.py with a function is_valid_port(p) that returns True when 1 <= p <= 65535, otherwise False.',
    file: 'validate_port.py',
    verify: PY(
      'assert is_valid_port(80) is True\n' +
        'assert is_valid_port(0) is False\n' +
        'assert is_valid_port(65536) is False\n' +
        'assert is_valid_port(65535) is True',
    ),
  },
  {
    id: 'py_validate_name',
    lang: 'python',
    task: 'Create a file named validate_name.py with a function is_valid_name(n) that returns True when n is not empty, otherwise False.',
    file: 'validate_name.py',
    verify: PY(
      'assert is_valid_name("ada") is True\n' +
        'assert is_valid_name("") is False',
    ),
  },
  {
    id: 'py_validate_code',
    lang: 'python',
    task: 'Create a file named validate_code.py with a function is_valid_code(c) that returns True when c is 3 characters long, otherwise False.',
    file: 'validate_code.py',
    verify: PY(
      'assert is_valid_code("abc") is True\n' +
        'assert is_valid_code("ab") is False\n' +
        'assert is_valid_code("abcd") is False',
    ),
  },
  {
    id: 'py_nonempty_or',
    lang: 'python',
    task: 'Create a file named first_nonempty.py with a function first_nonempty(a, b) that returns a if a is not empty, otherwise returns b.',
    file: 'first_nonempty.py',
    verify: PY(
      'assert first_nonempty("x", "y") == "x"\n' +
        'assert first_nonempty("", "y") == "y"',
    ),
  },
  {
    id: 'py_default_port',
    lang: 'python',
    task: 'Create a file named port_or_default.py with a function port_or_default(p) that returns p if p is greater than 0, otherwise returns 8080.',
    file: 'port_or_default.py',
    verify: PY(
      'assert port_or_default(3000) == 3000\n' +
        'assert port_or_default(0) == 8080\n' +
        'assert port_or_default(-1) == 8080',
    ),
  },
  {
    id: 'py_clamp_zero',
    lang: 'python',
    task: 'Create a file named non_negative.py with a function non_negative(n) that returns n if n is greater than or equal to 0, otherwise returns 0.',
    file: 'non_negative.py',
    verify: PY(
      'assert non_negative(5) == 5\n' +
        'assert non_negative(-3) == 0\n' +
        'assert non_negative(0) == 0',
    ),
  },
  {
    id: 'py_first_char',
    lang: 'python',
    task: 'Create a file named first_char.py with a function first_char(s) that returns the first character of s, or an empty string when s is empty.',
    file: 'first_char.py',
    verify: PY(
      'assert first_char("abc") == "a"\n' +
        'assert first_char("") == ""',
    ),
  },
  {
    id: 'py_is_long',
    lang: 'python',
    task: 'Create a file named is_long.py with a function is_long(s) that returns True when the length of s is greater than 10, otherwise False.',
    file: 'is_long.py',
    verify: PY(
      'assert is_long("a" * 11) is True\n' +
        'assert is_long("a" * 10) is False\n' +
        'assert is_long("") is False',
    ),
  },
  {
    id: 'ts_is_even',
    lang: 'typescript',
    task: 'Create a file named is_even.ts with an exported function isEven(n) that returns true when n is divisible by 2.',
    file: 'is_even.ts',
    verify:
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      '_a(isEven(2) === true, "2");\n' +
      '_a(isEven(3) === false, "3");\n' +
      '_a(isEven(-4) === true, "-4");\n' +
      'console.log("OK");\n',
  },
  {
    id: 'ts_clamp100',
    lang: 'typescript',
    task: 'Create a file named clamp100.ts with an exported function clamp100(n) that returns 100 when n is greater than 100, otherwise returns n.',
    file: 'clamp100.ts',
    verify:
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      '_a(clamp100(50) === 50, "under");\n' +
      '_a(clamp100(150) === 100, "over");\n' +
      '_a(clamp100(100) === 100, "edge");\n' +
      'console.log("OK");\n',
  },
  {
    id: 'ts_has_prefix',
    lang: 'typescript',
    task: 'Create a file named has_prefix.ts with an exported function hasPrefix(s) that returns true when s starts with "tp", otherwise false.',
    file: 'has_prefix.ts',
    verify:
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      '_a(hasPrefix("tpbank") === true, "yes");\n' +
      '_a(hasPrefix("bank") === false, "no");\n' +
      'console.log("OK");\n',
  },
  {
    id: 'ts_or_default',
    lang: 'typescript',
    task: 'Create a file named or_default.ts with an exported function orDefault(v, d) that returns v when v is greater than 0, otherwise returns d.',
    file: 'or_default.ts',
    verify:
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      '_a(orDefault(1, 9) === 1, "given");\n' +
      '_a(orDefault(0, 9) === 9, "default");\n' +
      'console.log("OK");\n',
  },
];

/**
 * Transformation suite: string and number munging, the other half of the
 * mechanical-code sweet spot.
 */
export const TRANSFORM_TASKS: EvalTask[] = [
  {
    id: 'py_trim',
    lang: 'python',
    task: 'Create a file named trim.py with a function trim(s) that returns s with leading and trailing whitespace removed.',
    file: 'trim.py',
    verify: PY(
      'assert trim("  hi  ") == "hi"\n' +
        'assert trim("hi") == "hi"',
    ),
  },
  {
    id: 'py_upper',
    lang: 'python',
    task: 'Create a file named upper.py with a function shout(s) that returns s uppercased.',
    file: 'upper.py',
    verify: PY(
      'assert shout("hi") == "HI"\n' +
        'assert shout("") == ""',
    ),
  },
  {
    id: 'py_prefix_len',
    lang: 'python',
    task: 'Create a file named take.py with a function take(s, n) that returns the first n characters of s.',
    file: 'take.py',
    verify: PY(
      'assert take("abcdef", 3) == "abc"\n' +
        'assert take("ab", 5) == "ab"',
    ),
  },
  {
    id: 'py_join_comma',
    lang: 'python',
    task: 'Create a file named comma.py with a function comma(items) that returns the items joined by ", ".',
    file: 'comma.py',
    verify: PY(
      'assert comma(["a", "b"]) == "a, b"\n' +
        'assert comma([]) == ""',
    ),
  },
  {
    id: 'py_abs_val',
    lang: 'python',
    task: 'Create a file named magnitude.py with a function magnitude(n) that returns the absolute value of n.',
    file: 'magnitude.py',
    verify: PY(
      'assert magnitude(-3) == 3\n' +
        'assert magnitude(3) == 3\n' +
        'assert magnitude(0) == 0',
    ),
  },
  {
    id: 'py_repeat_str',
    lang: 'python',
    task: 'Create a file named repeat_str.py with a function repeat_str(s) that returns s repeated 2 times.',
    file: 'repeat_str.py',
    verify: PY(
      'assert repeat_str("ab") == "abab"\n' +
        'assert repeat_str("") == ""',
    ),
  },
  {
    id: 'py_replace_at',
    lang: 'python',
    task: 'Create a file named replace_at.py with a function replace_at(s) that returns s with every "a" replaced by "b".',
    file: 'replace_at.py',
    verify: PY(
      'assert replace_at("banana") == "bbnbnb"\n' +
        'assert replace_at("") == ""',
    ),
  },
  {
    id: 'ts_trim',
    lang: 'typescript',
    task: 'Create a file named trim.ts with an exported function trim(s) that returns s with leading and trailing whitespace removed.',
    file: 'trim.ts',
    verify:
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      '_a(trim("  hi  ") === "hi", "padded");\n' +
      '_a(trim("hi") === "hi", "clean");\n' +
      'console.log("OK");\n',
  },
  {
    id: 'ts_reverse',
    lang: 'typescript',
    task: 'Create a file named reverse.ts with an exported function reverse(s) that returns s reversed.',
    file: 'reverse.ts',
    verify:
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      '_a(reverse("abc") === "cba", "abc");\n' +
      '_a(reverse("") === "", "empty");\n' +
      'console.log("OK");\n',
  },
  {
    id: 'ts_lower',
    lang: 'typescript',
    task: 'Create a file named lower.ts with an exported function lower(s) that returns s lowercased.',
    file: 'lower.ts',
    verify:
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      '_a(lower("ABC") === "abc", "ABC");\n' +
      '_a(lower("") === "", "empty");\n' +
      'console.log("OK");\n',
  },
  {
    id: 'ts_pad_start',
    lang: 'typescript',
    task: 'Create a file named pad_start.ts with an exported function padStart2(s) that returns s padded at the start with "0" to a length of 3.',
    file: 'pad_start.ts',
    verify:
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      '_a(padStart2("7") === "007", "one");\n' +
      '_a(padStart2("1234") === "1234", "long");\n' +
      'console.log("OK");\n',
  },
];

/** Model pricing per million tokens, for real cost. Unlisted models cost 0. */
export const MODEL_PRICING: Record<string, { input: number; output: number }> = {
  'stealth/space-bunny-alpha': { input: 0, output: 0 },
  'nvidia/nemotron-3-super-120b-a12b:free': { input: 0, output: 0 },
};

export function priceFor(model: string): { input: number; output: number } {
  return MODEL_PRICING[model] ?? { input: 0, output: 0 };
}

export const ALL_TASKS: EvalTask[] = [
  ...EVAL_TASKS,
  ...SCALE_TASKS,
  ...GUARD_TASKS,
  ...TRANSFORM_TASKS,
];

/**
 * Edit suite: modify a function that already exists in a real file.
 *
 * This is where the token-minimisation claim actually lives — the model reads a
 * compressed index instead of whole files, and emits a handful of opcodes
 * instead of a rewritten file. The generation suites above deliberately say
 * nothing about that path.
 */
export interface EditTask {
  id: string;
  task: string;
  /** Checked against the file after the patch is applied. */
  verify: string;
}

export const EDIT_FIXTURE = `export interface User {
  id: number;
  name: string;
}

export function getUserName(user: User | null): string {
  return user ? user.name : 'unknown';
}

export function formatCount(n: number): string {
  return n + ' items';
}

export function clampScore(n: number): number {
  return n;
}
`;

export const EDIT_TASKS: EditTask[] = [
  {
    id: 'edit_unknown_to_empty',
    task: "In getUserName, when the user is null return an empty string '' instead of 'unknown'.",
    verify:
      'import { getUserName } from "./service.js";\n' +
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      "_a(getUserName({ id: 1, name: 'ada' }) === 'ada', 'named user');\n" +
      "_a(getUserName(null) === '', 'null user must be empty string');\n" +
      'console.log("OK");\n',
  },
  {
    id: 'edit_clamp_guard',
    task: 'clampScore must return 0 when the input is negative, otherwise return the input unchanged.',
    verify:
      'import { clampScore } from "./service.js";\n' +
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      '_a(clampScore(5) === 5, "positive passes through");\n' +
      '_a(clampScore(-2) === 0, "negative clamps to zero");\n' +
      '_a(clampScore(0) === 0, "zero stays zero");\n' +
      'console.log("OK");\n',
  },
  {
    id: 'edit_count_format',
    task: "formatCount must return the string 'none' when n is 0, otherwise n + ' items'.",
    verify:
      'import { formatCount } from "./service.js";\n' +
      'function _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n' +
      "_a(formatCount(0) === 'none', 'zero');\n" +
      "_a(formatCount(3) === '3 items', 'three');\n" +
      "_a(formatCount(1) === '1 items', 'one');\n" +
      'console.log("OK");\n',
  },
];

/**
 * Reference implementations for the edit tasks.
 *
 * Each edit task states the intended behaviour, and the verifier checks it by
 * executing code. A task whose `verify` block cannot pass against *any*
 * implementation is a broken task, not a broken patch — this map is what proves
 * the suite is satisfiable.
 */
export const EDIT_REFERENCE_IMPLS: Record<string, string> = {
  edit_unknown_to_empty: EDIT_FIXTURE.replace("'unknown'", "''"),
  edit_clamp_guard: EDIT_FIXTURE.replace(
    'export function clampScore(n: number): number {\n  return n;',
    'export function clampScore(n: number): number {\n  if (n < 0) return 0;\n  return n;',
  ),
  edit_count_format: EDIT_FIXTURE.replace(
    "return n + ' items';",
    "return n === 0 ? 'none' : n + ' items';",
  ),
};
