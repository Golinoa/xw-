import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = process.cwd();

/**
 * 实际被部署的前端产物目录（相对 `udone/`）。
 *
 * 前端默认入口切到新工程后，这份产物**不再由本仓 `pnpm build` 生成**（那是
 * `admin-clean` 的事），所以「产物在不在」取决于跑在哪个流水线里。目录只在这里
 * 写一次，`wrangler.toml` 的断言与扫描都从它派生。
 */
export const FRONTEND_DIST = '../admin-clean/apps/web-antd/dist';

/**
 * 设为 `1` 时产物缺失即失败。
 *
 * 只有「产物刚被构建出来」的流水线该设它（见 `web-antd-deploy.yml`）；
 * `ci.yml` 的质量门禁不构建新前端，那里缺产物是正常的，但**必须明确打印跳过**，
 * 不能静默当作扫过了。
 */
export const REQUIRE_ARTIFACT_ENV = 'REQUIRE_FRONTEND_DIST';

/** Every literal that must appear in wrangler.toml for a deployable Worker. */
export const WRANGLER_REQUIREMENTS = [
  'name = "udone-oms"',
  'main = "apps/api/src/index.ts"',
  `directory = "${FRONTEND_DIST}"`,
  'not_found_handling = "single-page-application"',
  // /s/* 必须走 Worker：M5 对外分享页由 Worker 注入 noindex 等安全头再转发 share.html。
  'run_worker_first = ["/api/*", "/.well-known/*", "/s/*"]',
  '[version_metadata]',
  'binding = "CF_VERSION_METADATA"',
  '[observability]',
] as const;

/** Server-only values the Worker type surface must declare. */
export const WORKER_ENV_VARIABLES = [
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  /**
   * 幂等签名密钥。缺它不会报错，只会让幂等命名空间退化成令牌哈希：
   * access token 一刷新，同一笔重复提交就落两行。这类「配了但没配」没有任何
   * 运行期信号，只能靠门禁盯住名字——所以它必须出现在类型面与样例里。
   */
  'SUPABASE_JWT_SECRET',
  'ALLOW_LOCAL_JWT_AUTH',
] as const;

/** Variables .env.example must document; secrets stay blank, config carries a usable default. */
export const ENV_EXAMPLE_VARIABLES = [
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_JWT_SECRET',
  'ALLOWED_ORIGINS',
  'RATE_LIMIT_PER_MINUTE',
  'ALLOW_LOCAL_JWT_AUTH',
] as const;

const BLANK_IN_EXAMPLE = new Set([
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_JWT_SECRET',
]);

async function readText(path: string): Promise<string> {
  try {
    return await readFile(resolve(root, path), 'utf8');
  } catch {
    return '';
  }
}

async function filesUnder(path: string): Promise<string[]> {
  try {
    const entries = await readdir(resolve(root, path), { withFileTypes: true });
    const nested = await Promise.all(
      entries.map((entry) => {
        const child = join(path, entry.name);
        return entry.isDirectory() ? filesUnder(child) : Promise.resolve([child]);
      }),
    );
    return nested.flat();
  } catch {
    return [];
  }
}

function dotenvValues(contents: string): Array<{ name: string; value: string }> {
  return contents.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) return [];
    return [{ name: match[1], value: match[2].replace(/^(["'])(.*)\1$/, '$2') }];
  });
}

export function hasSecretLeak(
  artifacts: readonly string[],
  secretValues: readonly string[],
): boolean {
  return artifacts.some(
    (artifact) =>
      /service_role_[A-Za-z0-9_-]{20,}/i.test(artifact) ||
      secretValues.some((value) => Boolean(value) && artifact.includes(value)),
  );
}

export async function checkDeployConfig(): Promise<string[]> {
  const issues: string[] = [];
  const config = await readText('wrangler.toml');
  const workerEnv = await readText('apps/api/src/env.d.ts');
  const example = await readText('.env.example');
  const configRequirements = WRANGLER_REQUIREMENTS;
  for (const requirement of configRequirements) {
    if (!config.includes(requirement))
      issues.push(`Wrangler configuration is missing ${requirement}`);
  }
  if (/ATTACHMENTS|r2_buckets|R2_OPTIONAL/i.test(config)) {
    issues.push('Wrangler configuration must not require deferred object storage');
  }

  /**
   * 判的是**声明**，不是提到。
   *
   * 第一版用的是 `workerEnv.includes(name)`，变异当场打穿：把 `env.d.ts` 里的
   * `SUPABASE_JWT_SECRET?: string;` 整行删掉，门禁依然绿——因为上面的注释里写着
   * 「不能拿 SUPABASE_JWT_SECRET 是否存在当开关」。注释提到一个名字，和类型面声明它
   * 能读到它，是两件事，而只有后者能让 `context.env.X` 通过编译。
   */
  for (const name of WORKER_ENV_VARIABLES) {
    const declared = new RegExp(`^\\s*${name}\\??:\\s*string;`, 'm').test(workerEnv);
    if (!declared) issues.push(`Worker environment types are missing ${name}`);
  }
  for (const name of ENV_EXAMPLE_VARIABLES) {
    const assignment = example.match(new RegExp(`^${name}=(.*)$`, 'm'));
    if (!assignment) {
      issues.push(`.env.example is missing ${name}`);
      continue;
    }
    const value = assignment[1].trim();
    if (BLANK_IN_EXAMPLE.has(name) && value) {
      issues.push(`.env.example must not contain a ${name} value`);
    }
    if (!BLANK_IN_EXAMPLE.has(name) && !value) {
      issues.push(`.env.example must document a usable ${name} default`);
    }
    if (name === 'ALLOWED_ORIGINS' && value === '*') {
      issues.push('.env.example must not allow wildcard origins');
    }
    if (name === 'ALLOW_LOCAL_JWT_AUTH' && value !== 'false') {
      issues.push('.env.example must leave the local JWT channel off');
    }
  }

  /**
   * 本地模板与样例必须同键集合。
   *
   * `.env.example` 是文档，`.dev.vars.example` 是 `wrangler dev` 的填法。两者键集合一旦
   * 漂移，新加的服务端变量就只在其中一处出现，照另一处配的人会得到缺项的工作副本；
   * 症状不是启动失败，而是某个能力运行期静默降级（例如幂等退化为令牌哈希）。
   */
  const devVars = await readText('.dev.vars.example');
  if (!devVars) {
    issues.push('Local template .dev.vars.example is missing');
  } else {
    const documented = new Set(dotenvValues(example).map((item) => item.name));
    const templated = new Set(dotenvValues(devVars).map((item) => item.name));
    for (const name of documented) {
      if (!templated.has(name)) issues.push(`.dev.vars.example is missing ${name}`);
    }
    for (const name of templated) {
      if (!documented.has(name))
        issues.push(`.dev.vars.example documents ${name}, which .env.example does not`);
    }
  }

  /**
   * 本地自签令牌通道在生产里出现即失败，不看值是什么。
   *
   * 关掉的写法有很多种（`"false"`、注释、删掉），而「配了但没生效」与
   * 「配了且生效」在部署日志里长得一样。所以这条断言不判断语义，只判断
   * **这个名字有没有出现在部署配置里**：出现就要人来看一眼，没出现就不可能被打开。
   */
  if (/ALLOW_LOCAL_JWT_AUTH/i.test(config)) {
    issues.push('Wrangler configuration must not define ALLOW_LOCAL_JWT_AUTH');
  }

  const artifactPaths = await filesUnder(FRONTEND_DIST);
  if (artifactPaths.length === 0) {
    if (process.env[REQUIRE_ARTIFACT_ENV] === '1') {
      issues.push(`前端产物目录为空：${FRONTEND_DIST}（该流水线本应已构建）`);
    } else {
      console.log(
        `跳过前端产物密钥扫描：${FRONTEND_DIST} 不存在（未设 ${REQUIRE_ARTIFACT_ENV}=1）`,
      );
    }
  }
  const artifacts = await Promise.all(artifactPaths.map((path) => readText(path)));
  const secretValues: string[] = [];
  for (const name of ['SUPABASE_SERVICE_ROLE_KEY', 'VITE_SUPABASE_SERVICE_ROLE_KEY']) {
    const value = process.env[name];
    if (value) secretValues.push(value);
  }
  for (const directory of [root, resolve(root, FRONTEND_DIST)]) {
    const directoryFiles = await readdir(directory).catch(() => [] as string[]);
    const localEnvFiles = directoryFiles
      .filter((name) => /^\.dev\.vars(?:\..*)?$|^\.env(?:\..*)?$/.test(name))
      .map((name) => resolve(directory, name));
    for (const path of localEnvFiles) {
      const values = dotenvValues(await readFile(path, 'utf8'));
      for (const item of values) {
        if (/SERVICE_ROLE|SECRET|PASSWORD|TOKEN/i.test(item.name) && item.value)
          secretValues.push(item.value);
      }
    }
  }
  if (hasSecretLeak(artifacts, secretValues))
    issues.push('A server-side secret value appears in frontend build output');

  return issues;
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('/scripts/check-deploy-config.ts')) {
  void checkDeployConfig()
    .then((issues) => {
      if (issues.length) {
        console.error(
          `Deployment configuration check failed (${issues.length} issue${issues.length === 1 ? '' : 's'}):`,
        );
        for (const issue of issues) console.error(`- ${issue}`);
        process.exitCode = 1;
      } else {
        console.log('Deployment configuration checks passed.');
      }
    })
    .catch(() => {
      console.error('Deployment configuration check could not complete.');
      process.exitCode = 1;
    });
}
