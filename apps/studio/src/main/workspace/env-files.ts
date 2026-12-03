export function isEnvFile(relPath: string): boolean {
  const base = relPath.slice(relPath.lastIndexOf('/') + 1).toLowerCase();
  return base === '.env' || base.startsWith('.env.');
}

// The first two are `isEnvFile` as gitignore patterns. Written to `.git/info/exclude`, not a committed file: a user `.gitignore` stays byte-identical (ONL-2177).
export const STUDIO_EXCLUDE_RULES: readonly string[] = [
  '.env',
  '.env.*',
  'node_modules/',
  '.DS_Store',
  'Thumbs.db',
  'dist/',
  'build/',
  '.next/',
  'out/',
  '.turbo/',
  '*.pem',
  '*.key',
  '*.p12',
  'credentials.json',
  'credentials.yml',
  '.npmrc',
  '.netrc',
  'service-account*.json',
];

for (const rule of STUDIO_EXCLUDE_RULES) {
  if (!/^[\w.*-]+\/?$/.test(rule) || (rule.endsWith('/') && rule.includes('*'))) {
    throw new Error(`An exclude rule must be one name or one basename glob; ${rule} is neither.`);
  }
}

const EXCLUDED_DIR_NAMES = new Set(
  STUDIO_EXCLUDE_RULES.filter((rule) => rule.endsWith('/')).map((rule) => rule.slice(0, -1)),
);
const EXCLUDED_FILE_NAMES = STUDIO_EXCLUDE_RULES.filter((rule) => !rule.endsWith('/')).map(basenameGlob);

function basenameGlob(rule: string): RegExp {
  const escaped = rule.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\-]/g, '\\$&'));
  return new RegExp(`^${escaped.join('[^/]*')}$`);
}

export function isStudioExcludedDir(name: string): boolean {
  return EXCLUDED_DIR_NAMES.has(name);
}

export function isStudioExcludedFile(name: string): boolean {
  return isEnvFile(name) || EXCLUDED_FILE_NAMES.some((pattern) => pattern.test(name));
}

export function studioExcludePathspecs(): string[] {
  return STUDIO_EXCLUDE_RULES.map((rule) =>
    rule.endsWith('/') ? `:(exclude,glob)**/${rule}**` : `:(exclude,glob)**/${rule}`,
  );
}
