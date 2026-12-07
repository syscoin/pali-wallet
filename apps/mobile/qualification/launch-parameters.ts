import { httpLaunch, type HttpLaunch } from './http-contract.ts';

export type QualificationPhase = 'create' | 'restart';
export type QualificationScenario = 'import' | 'generate';

/** This parser is confined to the dedicated public-fixture binary. */
export function assertQualificationBuild(iosIdentifier: unknown, androidIdentifier: unknown): void {
  if (iosIdentifier !== 'com.paliwallet.qualification' || androidIdentifier !== 'com.paliwallet.qualification')
    throw Error('QUALIFICATION_BUILD_IDENTIFIER_REQUIRED');
}

export function parseQualificationLaunch(raw: unknown): {
  phase: QualificationPhase;
  scenario: QualificationScenario;
  address: string | null;
  wordCount?: 12 | 24;
  http?: HttpLaunch;
} {
  if (typeof raw !== 'string' || raw.length > 2048) throw Error('QUALIFICATION_LINK_INVALID');
  let url: URL;
  try { url = new URL(raw); } catch { throw Error('QUALIFICATION_LINK_INVALID'); }
  const keys = [...url.searchParams.keys()];
  const phase = url.searchParams.get('phase');
  const scenario = url.searchParams.get('scenario');
  const address = url.searchParams.get('address');
  const wordCount = url.searchParams.get('wordCount');
  if (url.protocol !== 'pali-wallet-qualification:' || url.hostname !== 'run' ||
    !['', '/'].includes(url.pathname) || url.username || url.password || url.port || url.hash ||
    keys.some((key) => !['phase', 'scenario', 'address', 'wordCount', 'httpPort', 'httpToken'].includes(key)) || new Set(keys).size !== keys.length ||
    !['create', 'restart'].includes(phase ?? '') || !['import', 'generate'].includes(scenario ?? '') ||
    (wordCount !== null && (scenario !== 'generate' || (wordCount !== '12' && wordCount !== '24'))) ||
    (phase === 'create' ? address !== null : typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(address)))
    throw Error('QUALIFICATION_LINK_INVALID');
  const http = url.searchParams.has('httpPort') || url.searchParams.has('httpToken')
    ? httpLaunch(url.searchParams.get('httpPort'), url.searchParams.get('httpToken')) : undefined;
  return { phase: phase as QualificationPhase, scenario: scenario as QualificationScenario, address,
    ...(wordCount !== null ? { wordCount: wordCount === '24' ? 24 as const : 12 as const } : {}),
    ...(http ? { http } : {}) };
}
