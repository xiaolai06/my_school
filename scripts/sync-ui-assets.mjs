/** Publish manifest-backed UI images without resizing or recompression. */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = resolve(root, 'UI/access');
const targetRoot = resolve(root, 'apps/web/public/orulink');
const registryFile = resolve(root, 'apps/web/src/lib/assets.ts');
const manifest = JSON.parse(await readFile(resolve(sourceRoot, 'asset-manifest.json'), 'utf8'));
const physicalSourceRoot = await realpath(sourceRoot);
const assets = {};
const prepared = [];

function isInside(parent, child) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

if (!Array.isArray(manifest.assets) || manifest.assets.length !== manifest.coreAssetCount) {
  throw new Error('The UI asset manifest has an invalid asset count');
}

// Check the full source set before writing any published file.
for (const asset of manifest.assets) {
  if (!/^(campus|robot)\/[a-z0-9-]+\.(?:webp|png)$/.test(asset.path)) {
    throw new Error(`Unsupported asset path: ${asset.path}`);
  }
  if (asset.publicUrl !== `/orulink/${asset.path}`) {
    throw new Error(`Invalid public URL: ${asset.id}`);
  }
  if (!Number.isInteger(asset.width) || asset.width < 1 || !Number.isInteger(asset.height) || asset.height < 1) {
    throw new Error(`Invalid native dimensions: ${asset.id}`);
  }
  const source = await realpath(resolve(sourceRoot, asset.path));
  if (!isInside(physicalSourceRoot, source)) throw new Error(`Source escapes asset package: ${asset.id}`);
  const data = await readFile(source);
  if (data.byteLength !== asset.byteSize || createHash('sha256').update(data).digest('hex') !== asset.sha256) {
    throw new Error(`Asset differs from its manifest: ${asset.id}`);
  }
  const key = asset.id.replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase());
  if (Object.hasOwn(assets, key)) throw new Error(`Duplicate asset key: ${key}`);
  assets[key] = {
    publicUrl: asset.publicUrl,
    width: asset.width,
    height: asset.height,
    objectFit: asset.objectFit,
    objectPosition: asset.objectPosition,
  };
  prepared.push({ source, destination: resolve(targetRoot, asset.path) });
}

for (const { source, destination } of prepared) {
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
}
await mkdir(dirname(registryFile), { recursive: true });
await writeFile(registryFile,
  `// Generated from UI/access/asset-manifest.json by npm run assets.\n` +
  `// Update the source package, then regenerate; do not hand-edit this registry.\n` +
  `export const orulinkAssets = ${JSON.stringify(assets, null, 2)} as const;\n` +
  `export type OrulinkAssetKey = keyof typeof orulinkAssets;\n`, 'utf8');
console.log(`Synced ${prepared.length} UI image assets and the typed registry from UI/access.`);
