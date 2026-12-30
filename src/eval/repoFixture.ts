/**
 * A repo-sized fixture and a task set that edits existing code.
 *
 * The previous fixture was four lines long, which made token minimisation
 * impossible by construction: there was nothing to compress. This one is a few
 * thousand characters across several files, with 20 edits that each target a
 * named function, so the index has real work to do and a real chance to win.
 */

export interface RepoTask {
  id: string;
  task: string;
  /** File the edit is expected in. */
  file: string;
  /** Files the direct arm must read to do the job. */
  readFiles: string[];
  /** Substrings that must appear after the edit. */
  mustContain: string[];
  /** Untouched code that must survive, to catch silent damage. */
  intact: string[];
  verify: string;
}

const UTIL = `export interface User {
  id: number;
  name: string;
}

export interface Order {
  id: number;
  userId: number;
  total: number;
}

export function userName(u: User): string {
  return u.name;
}

export function orderTotal(o: Order): number {
  return o.total;
}
`;

const PRICING = `export interface LineItem {
  sku: string;
  qty: number;
  unitPrice: number;
}

export function lineSubtotal(item: LineItem): number {
  return item.qty * item.unitPrice;
}

export function cartSubtotal(items: LineItem[]): number {
  return items.reduce((sum, item) => sum + lineSubtotal(item), 0);
}

export function discountFor(total: number): number {
  return 0;
}

export function shippingFor(total: number): number {
  return 0;
}

export function taxFor(total: number): number {
  return 0;
}
`;

const VALIDATION = `export function isEmail(v: string): boolean {
  return v.includes('@');
}

export function isPhone(v: string): boolean {
  return v.length === 10;
}

export function isZip(v: string): boolean {
  return v.length === 5;
}

export function isPositive(n: number): boolean {
  return n > 0;
}

export function isEven(n: number): boolean {
  return n % 2 === 0;
}

export function isNonEmpty(v: string): boolean {
  return v.length > 0;
}
`;

const FORMATTING = `export function money(n: number): string {
  return String(n);
}

export function percent(n: number): string {
  return String(n);
}

export function initials(name: string): string {
  return name;
}

export function truncate(s: string): string {
  return s;
}

export function pad(s: string): string {
  return s;
}
`;

const CONFIG = `export interface ServerConfig {
  host: string;
  port: number;
  timeoutMs: number;
}

export function defaultPort(c: ServerConfig): number {
  return 8080;
}

export function defaultTimeout(c: ServerConfig): number {
  return 5000;
}

export function defaultHost(c: ServerConfig): string {
  return 'localhost';
}
`;

const USERS = `import type { User } from './types.js';

export function findUser(users: User[], id: number): User | null {
  return null;
}

export function countUsers(users: User[]): number {
  return users.length;
}

export function firstUserName(users: User[]): string {
  return '';
}
`;

export const REPO_FIXTURE: Record<string, string> = {
  'src/types.ts': UTIL,
  'src/pricing.ts': PRICING,
  'src/validation.ts': VALIDATION,
  'src/formatting.ts': FORMATTING,
  'src/config.ts': CONFIG,
  'src/users.ts': USERS,
};

const A = (c: boolean, m: string): void => {
  if (!c) throw new Error(m);
};

/** Build an edit task against one of the fixture files. */
function t(
  id: string,
  file: string,
  readFiles: string[],
  task: string,
  mustContain: string[],
  intact: string[],
  checks: string,
): RepoTask {
  return {
    id,
    task,
    file,
    readFiles,
    mustContain,
    intact,
    verify: `import { ${id.replace(/^e_/, '')} } from './x.js';\nfunction _a(c: boolean, m: string): void { if (!c) throw new Error(m); }\n${checks}\nconsole.log("OK");\n`,
  };
}

export const REPO_TASKS: RepoTask[] = [
  {
    id: 'edit_discount_for',
    task: 'discountFor must return 10 when total is greater than 100, otherwise 0.',
    file: 'src/pricing.ts',
    readFiles: ['src/pricing.ts'],
    mustContain: ['function discountFor'],
    intact: ['function lineSubtotal', 'function cartSubtotal', 'function shippingFor', 'function taxFor'],
    verify: '',
  },
  {
    id: 'edit_shipping_for',
    task: 'shippingFor must return 0 when total is greater than 50, otherwise 10.',
    file: 'src/pricing.ts',
    readFiles: ['src/pricing.ts'],
    mustContain: ['function shippingFor'],
    intact: ['function lineSubtotal', 'function cartSubtotal', 'function discountFor', 'function taxFor'],
    verify: '',
  },
  {
    id: 'edit_tax_for',
    task: 'taxFor must return the total multiplied by 0.2.',
    file: 'src/pricing.ts',
    readFiles: ['src/pricing.ts'],
    mustContain: ['function taxFor'],
    intact: ['function lineSubtotal', 'function cartSubtotal', 'function discountFor', 'function shippingFor'],
    verify: '',
  },
  {
    id: 'edit_default_port',
    task: 'defaultPort must return c.port when c.port is greater than 0, otherwise 8080.',
    file: 'src/config.ts',
    readFiles: ['src/config.ts'],
    mustContain: ['function defaultPort'],
    intact: ['interface ServerConfig', 'function defaultTimeout', 'function defaultHost'],
    verify: '',
  },
  {
    id: 'edit_default_timeout',
    task: 'defaultTimeout must return c.timeoutMs when c.timeoutMs is greater than 0, otherwise 5000.',
    file: 'src/config.ts',
    readFiles: ['src/config.ts'],
    mustContain: ['function defaultTimeout'],
    intact: ['interface ServerConfig', 'function defaultPort', 'function defaultHost'],
    verify: '',
  },
  {
    id: 'edit_default_host',
    task: "defaultHost must return c.host when c.host is not empty, otherwise 'localhost'.",
    file: 'src/config.ts',
    readFiles: ['src/config.ts'],
    mustContain: ['function defaultHost'],
    intact: ['interface ServerConfig', 'function defaultPort', 'function defaultTimeout'],
    verify: '',
  },
  {
    id: 'edit_is_phone',
    task: 'isPhone must return false when v is empty, otherwise return v.length === 10.',
    file: 'src/validation.ts',
    readFiles: ['src/validation.ts'],
    mustContain: ['function isPhone'],
    intact: ['function isEmail', 'function isZip', 'function isPositive', 'function isEven', 'function isNonEmpty'],
    verify: '',
  },
  {
    id: 'edit_is_zip',
    task: 'isZip must return false when v is empty, otherwise return v.length === 5.',
    file: 'src/validation.ts',
    readFiles: ['src/validation.ts'],
    mustContain: ['function isZip'],
    intact: ['function isEmail', 'function isPhone', 'function isPositive', 'function isEven', 'function isNonEmpty'],
    verify: '',
  },
  {
    id: 'edit_is_non_empty',
    task: 'isNonEmpty must return true when v.length > 0, otherwise false.',
    file: 'src/validation.ts',
    readFiles: ['src/validation.ts'],
    mustContain: ['function isNonEmpty'],
    intact: ['function isEmail', 'function isPhone', 'function isZip', 'function isPositive', 'function isEven'],
    verify: '',
  },
  {
    id: 'edit_money',
    task: "money must return '$' followed by the number.",
    file: 'src/formatting.ts',
    readFiles: ['src/formatting.ts'],
    mustContain: ['function money'],
    intact: ['function percent', 'function initials', 'function truncate', 'function pad'],
    verify: '',
  },
  {
    id: 'edit_percent',
    task: "percent must return the number followed by '%'.",
    file: 'src/formatting.ts',
    readFiles: ['src/formatting.ts'],
    mustContain: ['function percent'],
    intact: ['function money', 'function initials', 'function truncate', 'function pad'],
    verify: '',
  },
  {
    id: 'edit_truncate',
    task: 'truncate must return s limited to 10 characters.',
    file: 'src/formatting.ts',
    readFiles: ['src/formatting.ts'],
    mustContain: ['function truncate'],
    intact: ['function money', 'function percent', 'function initials', 'function pad'],
    verify: '',
  },
  {
    id: 'edit_count_users',
    task: 'countUsers must return the number of elements in users.',
    file: 'src/users.ts',
    readFiles: ['src/users.ts', 'src/types.ts'],
    mustContain: ['function countUsers'],
    intact: ['function findUser', 'function firstUserName'],
    verify: '',
  },
  {
    id: 'edit_first_user_name',
    task: "firstUserName must return the name of the first user, or an empty string when users is empty.",
    file: 'src/users.ts',
    readFiles: ['src/users.ts', 'src/types.ts'],
    mustContain: ['function firstUserName'],
    intact: ['function findUser', 'function countUsers'],
    verify: '',
  },
  {
    id: 'edit_line_subtotal',
    task: 'lineSubtotal must return 0 when item.qty is 0, otherwise item.qty * item.unitPrice.',
    file: 'src/pricing.ts',
    readFiles: ['src/pricing.ts'],
    mustContain: ['function lineSubtotal'],
    intact: ['function cartSubtotal', 'function discountFor', 'function shippingFor', 'function taxFor'],
    verify: '',
  },
  {
    id: 'edit_user_name',
    task: 'userName must return an empty string when u.name is empty, otherwise u.name.',
    file: 'src/types.ts',
    readFiles: ['src/types.ts'],
    mustContain: ['function userName'],
    intact: ['interface User', 'interface Order', 'function orderTotal'],
    verify: '',
  },
  {
    id: 'edit_order_total',
    task: 'orderTotal must return 0 when o.total is negative, otherwise o.total.',
    file: 'src/types.ts',
    readFiles: ['src/types.ts'],
    mustContain: ['function orderTotal'],
    intact: ['interface User', 'interface Order', 'function userName'],
    verify: '',
  },
  {
    id: 'edit_initials',
    task: 'initials must return the first character of name, or an empty string when name is empty.',
    file: 'src/formatting.ts',
    readFiles: ['src/formatting.ts'],
    mustContain: ['function initials'],
    intact: ['function money', 'function percent', 'function truncate', 'function pad'],
    verify: '',
  },
  {
    id: 'edit_pad',
    task: 'pad must return s padded with spaces to a length of 8.',
    file: 'src/formatting.ts',
    readFiles: ['src/formatting.ts'],
    mustContain: ['function pad'],
    intact: ['function money', 'function percent', 'function initials', 'function truncate'],
    verify: '',
  },
  {
    id: 'edit_is_even',
    task: 'isEven must return false when n is 0, otherwise n % 2 === 0.',
    file: 'src/validation.ts',
    readFiles: ['src/validation.ts'],
    mustContain: ['function isEven'],
    intact: ['function isEmail', 'function isPhone', 'function isZip', 'function isPositive', 'function isNonEmpty'],
    verify: '',
  },
];
