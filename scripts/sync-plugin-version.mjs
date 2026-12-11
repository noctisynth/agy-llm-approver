import { readFileSync, writeFileSync } from 'node:fs';

const pluginFile = new URL('../plugin/plugin.json', import.meta.url);
const packageFile = new URL('../package.json', import.meta.url);
const plugin = JSON.parse(readFileSync(pluginFile, 'utf8'));
const { version } = JSON.parse(readFileSync(packageFile, 'utf8'));

if (plugin.version !== version) {
  if (process.argv.includes('--check')) {
    throw new Error(
      `plugin/plugin.json has version ${plugin.version}, expected ${version}`,
    );
  }
  plugin.version = version;
  writeFileSync(pluginFile, `${JSON.stringify(plugin, null, 2)}\n`);
}
