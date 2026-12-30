import type { Command } from 'commander';
import chalk from 'chalk';
import { promises as fs } from 'fs';
import * as path from 'path';
import {
  buildLayeredRepoMap,
  renderLayer,
  normalizeDirArg,
  type LayeredRepoMap,
} from '../../indexer/layeredRepoMap.js';
import { printJson } from '../io.js';

interface MapJson {
  ok: boolean;
  root: string;
  version: number;
  dir: string;
  parent: string | null;
  dirs: string[];
  files: Array<{ alias: string; name: string; path: string; lang: string }>;
  text: string;
  error?: string;
}

export function registerMapCommand(program: Command): void {
  program
    .command('map')
    .description('Show the layered global alias map (tmc map . -> folders; tmc map src/ -> that folder)')
    .argument('[dir]', 'Folder to show (default: repo root / current folder)', '.')
    .option('--root <path>', 'Repository root (default: current directory)')
    .option('--json', 'Print JSON instead of text')
    .option('--version <n>', 'Map version number to stamp in the header', '1')
    .option('--no-save', 'Do not write .tmc/repo.map')
    .action(async (dirArg: string, options: { root?: string; json?: boolean; version?: string; save?: boolean }) => {
      try {
        const root = path.resolve(options.root ?? process.cwd());
        const dir = normalizeDirArg(dirArg);
        const version = Number(options.version ?? '1') || 1;
        const map: LayeredRepoMap = await buildLayeredRepoMap(root, version);
        const rendered = renderLayer(map, dir);
        if (!rendered.layer) {
          const available = Array.from(map.layers.keys()).map(d => (d === '' ? '.' : d + '/')).sort().join(', ');
          const msg = `Unknown folder '${dir}'. Available: ${available}`;
          if (options.json) printJson({ ok: false, root, version, dir, parent: null, dirs: [], files: [], text: '', error: msg } satisfies MapJson);
          else console.error(chalk.red(msg));
          process.exitCode = 1;
          return;
        }
        // full path mapping is useful for the shown layer only
        const files = rendered.layer.files.map(f => ({ alias: f.alias, name: f.name, path: f.path, lang: f.lang }));
        const out: MapJson = {
          ok: true, root, version, dir: rendered.dir, parent: rendered.layer.parent,
          dirs: rendered.layer.dirs, files, text: rendered.text,
        };
        if (options.save !== false) {
          const tmcDir = path.join(root, '.tmc');
          try {
            await fs.mkdir(tmcDir, { recursive: true });
            await fs.writeFile(path.join(tmcDir, 'repo.map'), rendered.text + '\n', 'utf-8');
          } catch { /* best-effort */ }
        }
        if (options.json) printJson(out);
        else console.log(rendered.text);
      } catch (err: any) {
        const msg = err?.message ?? String(err);
        if (options.json) printJson({ ok: false, root: '', version: 1, dir: '', parent: null, dirs: [], files: [], text: '', error: msg });
        else console.error(chalk.red(`[MAP_ERROR] ${msg}`));
        process.exitCode = 1;
      }
    });
}
