import { mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { selectHighestVersion } from './semver.mjs'

const REGISTRY = 'https://registry.npmjs.org'

function registryId(name) {
  return name.replace('/', '%2F')
}

/** Version keys in the packument are the source; dist-tags may lag behind prereleases. */
export function latestPublishedVersion(packument) {
  return selectHighestVersion(Object.keys(packument?.versions ?? {}))
}

export async function fetchPackument(name, fetchImpl = fetch) {
  const response = await fetchImpl(`${REGISTRY}/${registryId(name)}`, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  })
  if (!response.ok) throw new Error(`Cannot fetch npm packument for ${name}: HTTP ${response.status}`)
  return response.json()
}

export function issueMarker(version) {
  return `<!-- dsh-compat-version:${version} -->`
}

export function findOpenIssue(issues, version) {
  return (issues ?? [])
    .filter(issue => !issue.pull_request)
    .find(issue => String(issue.body ?? '').includes(issueMarker(version))) ?? null
}

export function buildIssue(version, contract) {
  const failed = (contract?.checks ?? []).filter(check => !check.ok)
  const lines = [
    issueMarker(version),
    '',
    `npm 上出现了更新的 DSH 版本 \`${version}\`。插件不再以版本号拦截加载，但自动契约检查发现以下内部接口可能已变化，需要适配：`,
    '',
  ]
  for (const check of failed) {
    const missing = check.missing?.length ? `缺失标记：${check.missing.map(item => `\`${item}\``).join('、')}` : ''
    const error = check.error ? `读取失败：${check.error}` : ''
    lines.push(`- \`${check.id}\`：${missing || error || (check.ok ? '' : '检查未通过')}`)
  }
  lines.push(
    '',
    '处理方式：',
    '',
    '1. 在本地安装该版本 DSH，运行 `npm run compat` 复核并查看安装目录 `docs/upgrade-guide/`。',
    '2. 适配插件后运行 `npm test`，并在真实 DSH 上重载验证。',
    '3. 更新 `.dsh-compat.json` 的 `verifiedDshVersion` 与本 issue 对应的验证结果。',
  )
  return {
    title: `[dsh-upstream] DSH ${version} 的内部接口可能变化，需要适配`,
    body: `${lines.join('\n')}\n`,
  }
}

export async function notifyIssue({ apiUrl = 'https://api.github.com', repo, token, version, contract, fetchImpl = fetch }) {
  if (!repo || !token) throw new Error('notifyIssue requires repo and token')
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'dsh-plugins-upstream-check',
  }
  const listResponse = await fetchImpl(`${apiUrl}/repos/${repo}/issues?state=open&per_page=100`, { headers })
  if (!listResponse.ok) throw new Error(`Cannot list issues: HTTP ${listResponse.status}`)
  const existing = findOpenIssue(await listResponse.json(), version)
  if (existing) return { action: 'existing', number: existing.number }

  const issue = buildIssue(version, contract)
  const createResponse = await fetchImpl(`${apiUrl}/repos/${repo}/issues`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(issue),
  })
  if (!createResponse.ok) throw new Error(`Cannot create issue: HTTP ${createResponse.status}`)
  const created = await createResponse.json()
  return { action: 'created', number: created.number }
}

function extractWithTar(args) {
  execFileSync('tar', args, { stdio: ['ignore', 'ignore', 'inherit'] })
}

export async function downloadPackageTarball(name, version, destDir, { fetchImpl = fetch, tar = extractWithTar } = {}) {
  const metadataResponse = await fetchImpl(`${REGISTRY}/${registryId(name)}/${encodeURIComponent(version)}`, {
    headers: { accept: 'application/json' },
  })
  if (!metadataResponse.ok) throw new Error(`Cannot fetch ${name}@${version}: HTTP ${metadataResponse.status}`)
  const metadata = await metadataResponse.json()
  const tarballUrl = metadata?.dist?.tarball
  if (!tarballUrl) throw new Error(`No tarball URL for ${name}@${version}`)

  const tarballResponse = await fetchImpl(tarballUrl)
  if (!tarballResponse.ok) throw new Error(`Cannot download ${tarballUrl}: HTTP ${tarballResponse.status}`)
  const bytes = Buffer.from(await tarballResponse.arrayBuffer())
  mkdirSync(destDir, { recursive: true })
  const tarballPath = join(destDir, 'package.tgz')
  writeFileSync(tarballPath, bytes)
  tar(['-xzf', tarballPath, '-C', destDir])
  return join(destDir, 'package')
}
