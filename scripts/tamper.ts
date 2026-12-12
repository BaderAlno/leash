// Demo helper. `npm run tamper` flips the first BLOCK in the local log to ALLOW (after a backup);
// `npm run untamper` restores the backup. Only the local log changes: the chain is untouched, which is the point.
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { LOG_FILE } from "../src/config.js";

const BACKUP = LOG_FILE.replace(/\.jsonl$/, ".backup.jsonl");
const mode = process.argv[2];

if (mode === "untamper") {
  if (!existsSync(BACKUP)) { console.log("Nothing to restore: the log is not tampered."); process.exit(0); }
  copyFileSync(BACKUP, LOG_FILE);
  rmSync(BACKUP);
  console.log("✅ Log restored. Refresh /verify: every row is ✅ again.");
} else if (mode === "tamper") {
  if (existsSync(BACKUP)) { console.log("Already tampered. Run npm run untamper first."); process.exit(1); }
  if (!existsSync(LOG_FILE)) { console.log(`No ${LOG_FILE} yet. Run npm run scripted first.`); process.exit(1); }
  const lines = readFileSync(LOG_FILE, "utf8").split("\n");
  const i = lines.findIndex(l => l.trim() && JSON.parse(l).decision === "BLOCK");
  if (i < 0) { console.log("No BLOCK record to tamper with."); process.exit(1); }
  copyFileSync(LOG_FILE, BACKUP);
  const rec = JSON.parse(lines[i]);
  rec.decision = "ALLOW";
  lines[i] = JSON.stringify(rec);
  writeFileSync(LOG_FILE, lines.join("\n"));
  console.log(`⚠️  Record #${rec.seq} (${rec.tool}) rewritten from BLOCK to ALLOW in the local log.\n   Refresh /verify: that row turns ❌. Restore with: npm run untamper`);
} else {
  console.log("Usage: tsx scripts/tamper.ts tamper|untamper");
  process.exit(1);
}
