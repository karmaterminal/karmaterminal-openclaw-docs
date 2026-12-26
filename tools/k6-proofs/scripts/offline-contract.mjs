import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Admission is explicit; missing safety declarations never mean false.
// Static manifests can describe the historical invocation whose corpus they
// inspect. Transport and explicit safety declarations own execution admission;
// their trace requirements remain review debt and never trigger a collector.
export function assertOfflineManifest(manifest) {
  const safety = manifest?.liveRunSafety;
  if (manifest?.schema !== 'openclaw.k6.proof-row-manifest.v1' ||
      !['offline', 'github-source-contract'].includes(manifest?.transport) ||
      !['read-only', 'source-status-formatter'].includes(manifest.toolSurface) ||
      manifest?.scenario?.status !== 'runnable' || manifest.mutates !== false ||
      safety?.classification !== 'k6-runnable' ||
      safety.requiresLiveGatewayToken !== false || safety.requiresTargetSessionKey !== false ||
      safety.requiresExternalAgentOrToolInvocation !== false) {
    throw new Error('selected declaration is not explicitly offline-safe');
  }
  if (manifest.transport === 'github-source-contract') {
    const source = manifest.sourceContract;
    const safePath = value => typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(value) && !value.includes('..');
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(source?.repository || '') ||
        !safePath(source?.path) || (source.legacyPath !== undefined && !safePath(source.legacyPath))) {
      throw new Error('offline source contract is malformed');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    for (const file of process.argv.slice(2)) assertOfflineManifest(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
