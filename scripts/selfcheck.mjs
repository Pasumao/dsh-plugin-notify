// 最小自检：发布前验证结构完整（离线、零依赖）。node scripts/selfcheck.mjs
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];

const pkgPath = join(root, "package.json");
if (!existsSync(pkgPath)) failures.push("缺 package.json");
else {
  let pkg;
  try { pkg = JSON.parse(readFileSync(pkgPath, "utf8")); }
  catch { failures.push("package.json 解析失败"); pkg = {}; }
  if (pkg.name && pkg.main && !existsSync(join(root, pkg.main)))
    failures.push(`入口不存在: ${pkg.main}`);
  if (pkg.dsh?.bundle?.patch && !existsSync(join(root, pkg.dsh.bundle.patch)))
    failures.push(`bundle patch 不存在: ${pkg.dsh.bundle.patch}`);
  const clientExport = pkg.exports?.["./client"];
  const clientPath = typeof clientExport === "string" ? clientExport : clientExport?.default;
  if (clientPath && !existsSync(join(root, clientPath)))
    failures.push(`client 入口不存在: ${clientPath}`);
  if (pkg.dsh?.client && !clientPath)
    failures.push("声明了 dsh.client 但缺 exports[\"./client\"]");
}

for (const f of [
  "README.md",
  "LICENSE",
  "lib/click.js",
  "lib/client.js",
  "scripts/toast-click.ps1",
  "scripts/test-click.mjs",
]) {
  if (!existsSync(join(root, f))) failures.push(`缺 ${f}`);
}

// inject 声明完整性：代码实际触达的宿主服务必须全部声明——cordis 下未声明的
// 服务在插件 ctx 上不可达，只会静默降级（校对批 H3 的根因）。
const indexPath = join(root, "lib", "index.js");
if (existsSync(indexPath)) {
  const src = readFileSync(indexPath, "utf8");
  const m = src.match(/export const inject = \[([^\]]*)\]/);
  if (!m) failures.push("lib/index.js 缺 inject 声明");
  else {
    const declared = m[1]
      .split(",")
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
      .filter(Boolean);
    for (const svc of ["systemPrompt", "workspaceRegistry", "sessionTitle", "agents"]) {
      if (!declared.includes(svc)) failures.push(`inject 缺声明: ${svc}`);
    }
  }
  // 服务声明后 format.js 应直访 ctx.<name>，不再走 ctx.get/optionalService 绕行。
  const formatPath = join(root, "lib", "format.js");
  if (existsSync(formatPath)) {
    const fmt = readFileSync(formatPath, "utf8");
    if (fmt.includes("optionalService") || fmt.includes("ctx.get("))
      failures.push("lib/format.js 仍用 ctx.get/optionalService 绕行（inject 声明后应直访）");
  }
}

if (failures.length) {
  for (const f of failures) console.error(`[FAIL] ${f}`);
  console.error(`${failures.length} 项失败`);
  process.exit(1);
}
console.log("[PASS] 结构完整，可发布");
