const fs = require('fs/promises');
const path = require('path');

const STORAGE_ROOT = path.resolve(
  process.env.PRIVATE_STORAGE_ROOT ||
  path.join(process.env.USERPROFILE, '.policeconnect-private')
);

function resolveStoragePath(storageKey) {
  const fullPath = path.join(STORAGE_ROOT, storageKey);

  const relative = path.relative(
    STORAGE_ROOT,
    fullPath
  );

  if (
    relative.startsWith('..') ||
    path.isAbsolute(relative)
  ) {
    throw new Error('Invalid storage key.');
  }

  return fullPath;
}

async function put(storageKey, buffer) {
  const fullPath = resolveStoragePath(storageKey);

  await fs.mkdir(
    path.dirname(fullPath),
    { recursive: true }
  );

  await fs.writeFile(
    fullPath,
    buffer,
    { flag: 'wx' }
  );

  return {
    storageKey,
    path: fullPath
  };
}

async function get(storageKey) {
  const fullPath = resolveStoragePath(storageKey);
  return fs.readFile(fullPath);
}

async function remove(storageKey) {
  const fullPath = resolveStoragePath(storageKey);
  await fs.unlink(fullPath);
}

module.exports = {
  put,
  get,
  remove,
  resolveStoragePath,
  STORAGE_ROOT
};