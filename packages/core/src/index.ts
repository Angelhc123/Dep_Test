export * from "./domain/types.js";
export * from "./versions/index.js";
export { ecosystemPlugin, ecosystemPlugins, pluginByOsvName } from "./ecosystems/index.js";
export type * from "./ecosystems/types.js";
export { parsePackageJson, nonRegistrySpec } from "./parsers/npm/package-json.js";
export { parseLockfile } from "./parsers/npm/lockfile.js";
export { parseRequirements, normalizePyName } from "./parsers/pypi/requirements.js";
export { resolveProject, type ResolveOptions, type ResolveResult } from "./resolver/resolve.js";
export * from "./sources/ports.js";
export { httpJson, HttpError, MemoryCache, RateLimiter, mapLimit } from "./sources/http.js";
export { OsvClient, OSV_BATCH_LIMIT } from "./sources/osv/osv-client.js";
export { NvdClient } from "./sources/nvd/nvd-client.js";
export { RegistryClient } from "./sources/registry/registry-client.js";
export { fetchGithubProject, parseGithubRepo, type GithubRepoRef } from "./sources/github/github-source.js";
export { readProjectDirectory, isManifestPath, isProjectFile } from "./project/files.js";
export { cvss3BaseScore } from "./analysis/cvss.js";
export { isAffected, fixedVersions } from "./analysis/affected.js";
export { buildRemediation, type RemediationInput } from "./analysis/remediation.js";
export { cweGuidance, extractWorkaround } from "./analysis/cwe-guidance.js";
export { malwareAlerts, registryAlerts, sortAlerts } from "./analysis/health.js";
export {
  DEFAULT_EPSS_THRESHOLD,
  PRIORITY_LABEL,
  priorityOf,
  priorityRank,
  riskOfPriority,
  worstPriority,
} from "./analysis/priority.js";
export { KevClient, KEV_URL } from "./sources/exploitation/kev-client.js";
export { DepsDevClient, DEPSDEV_URL } from "./sources/depsdev/depsdev-client.js";
export { OssIndexClient, OSSINDEX_URL, purlOf } from "./sources/ossindex/ossindex-client.js";
export { EndOfLifeClient, ENDOFLIFE_URL } from "./sources/endoflife/endoflife-client.js";
export { isRuntimeFile } from "./analysis/lifecycle.js";
export { isVexFile, parseVex, type VexStatement } from "./analysis/vex.js";
export { isSbomFile } from "./parsers/sbom.js";
export { packageUrl } from "./report/purl.js";
export { renderSarif } from "./report/sarif.js";
export { renderCycloneDx, renderOpenVex, renderSpdx } from "./report/sbom.js";
export { EpssClient, EPSS_URL } from "./sources/exploitation/epss-client.js";
export { VulnrichmentClient, vulnrichmentPath } from "./sources/exploitation/vulnrichment-client.js";
export {
  ExploitsClient,
  indexExploitDb,
  indexMetasploit,
  parseCsv,
} from "./sources/exploitation/exploits-client.js";
export {
  dedupe,
  isMalwareId,
  minSafeVersion,
  applyVulnrichment,
  normalizeVulnerability,
  shouldFail,
  summarize,
  type FailThreshold,
} from "./analysis/analyze.js";
export {
  MAX_HEALTH_PACKAGES,
  scanProject,
  SCANNER_VERSION,
  type ScanOptions,
  type ScanSources,
} from "./scan.js";
export { renderHtml } from "./report/html.js";
export { renderText } from "./report/text.js";
