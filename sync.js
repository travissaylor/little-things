// Sync with one JSON file in a private GitHub repo, using the REST "contents" API.
// The token is a fine-grained personal access token limited to that repo (Contents: read and write).

const API = 'https://api.github.com';
export const SYNC_FILE = 'little-things.json';

export class SyncError extends Error {}

function explain(status) {
  if (status === 401) return 'GitHub rejected the token. It may have expired; paste a new one.';
  if (status === 403) return 'The token can’t write to that repo. It needs Contents: read and write.';
  if (status === 404) return 'Repo not found, or the token doesn’t have access to it.';
  return `GitHub error ${status}.`;
}

async function gh(cfg, path, { method = 'GET', body, accept = 'application/vnd.github+json' } = {}) {
  let res;
  try {
    res = await fetch(`${API}/repos/${cfg.repo}${path}`, {
      method,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: accept,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new SyncError('Could not reach GitHub (offline?).');
  }
  return res;
}

const toB64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const fromB64 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

// Returns the repo, or throws a readable error.
export async function checkRepo(cfg) {
  const res = await gh(cfg, '');
  if (!res.ok) throw new SyncError(explain(res.status));
  const repo = await res.json();
  if (!repo.private) throw new SyncError('That repo is public. Use a private repo for your data.');
  return repo;
}

// Returns { data, sha }; data is null when the file doesn't exist yet.
export async function pull(cfg) {
  const path = `/contents/${SYNC_FILE}`;
  const res = await gh(cfg, path);
  if (res.status === 404) return { data: null, sha: null };
  if (!res.ok) throw new SyncError(explain(res.status));
  const meta = await res.json();
  let text;
  if (meta.encoding === 'base64' && meta.content) {
    text = fromB64(meta.content);
  } else {
    // Files over 1 MB come back without content; fetch the raw bytes instead.
    const raw = await gh(cfg, path, { accept: 'application/vnd.github.raw' });
    if (!raw.ok) throw new SyncError(explain(raw.status));
    text = await raw.text();
  }
  return { data: JSON.parse(text), sha: meta.sha };
}

// Writes the file. Returns { sha }, or { conflict: true } when someone else wrote it since we pulled.
export async function push(cfg, data, sha) {
  const res = await gh(cfg, `/contents/${SYNC_FILE}`, {
    method: 'PUT',
    body: { message: `Sync ${data.exported_at}`, content: toB64(JSON.stringify(data)), ...(sha ? { sha } : {}) },
  });
  if (res.status === 409 || res.status === 422) return { conflict: true };
  if (!res.ok) throw new SyncError(explain(res.status));
  return { sha: (await res.json()).content.sha };
}
