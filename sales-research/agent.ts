import Anthropic from "@anthropic-ai/sdk";
import { writeFileSync } from "fs";
import { SYSTEM_PROMPT, buildUserMessage } from "./prompts.js";
import { TOOL_DEFINITIONS, dispatchTool } from "./tools.js";

// ─── CLI args ────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);

function getArg(flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

function hasFlag(flag: string): boolean {
  return args.includes(flag);
}

if (hasFlag("--help") || hasFlag("-h")) {
  console.log(`
StackGen Sales Research Agent

Usage:
  npx tsx agent.ts --company <name> [options]

Options:
  --company <name>     Target company name (required)
  --domain <domain>    Company domain (e.g. autodesk.com) — improves match quality
  --mode account|contact  Research mode (default: account)
  --contact <name>     Contact full name — required for contact mode
  --output <file>      Save report to file (e.g. autodesk-brief.md)
  --help               Show this help

Environment variables:
  ANTHROPIC_API_KEY          Required
  ZOOMINFO_API_KEY           ZoomInfo direct token  (or use USERNAME+PASSWORD)
  ZOOMINFO_USERNAME          ZoomInfo username (email)
  ZOOMINFO_PASSWORD          ZoomInfo password
  APOLLO_API_KEY             Apollo.io API key
  HUBSPOT_ACCESS_TOKEN       HubSpot private app token
  BRAVE_SEARCH_API_KEY       Brave Search API key (optional, enables web search)

Examples:
  npx tsx agent.ts --company "Autodesk" --domain autodesk.com
  npx tsx agent.ts --company "Nielsen" --mode contact --contact "Jane Smith" --output nielsen-jane.md
`);
  process.exit(0);
}

const mode = (getArg("--mode") ?? "account") as "account" | "contact";
const company = getArg("--company");
const domain = getArg("--domain");
const contact = getArg("--contact");
const outputFile = getArg("--output");

if (!company && !domain) {
  console.error("Error: --company is required. Run with --help for usage.");
  process.exit(1);
}

if (mode === "contact" && !contact) {
  console.error("Error: --contact <name> is required for contact mode.");
  process.exit(1);
}

if (!process.env.ANTHROPIC_API_KEY) {
  console.error("Error: ANTHROPIC_API_KEY environment variable not set.");
  process.exit(1);
}

// ─── Agent loop ───────────────────────────────────────────────────────────────

const client = new Anthropic();

console.error(`
╔════════════════════════════════════════╗
║  StackGen Sales Research Agent         ║
╚════════════════════════════════════════╝
  Company : ${company ?? domain}${domain && company ? ` (${domain})` : ""}
  Mode    : ${mode}${contact ? `  │  Contact: ${contact}` : ""}
  Model   : claude-opus-4-7 (adaptive thinking)
`);

const userMessage = buildUserMessage({ mode, company, domain, contact });

const messages: Anthropic.MessageParam[] = [
  { role: "user", content: userMessage },
];

let finalReport = "";
const MAX_ITERATIONS = 25;

for (let i = 0; i < MAX_ITERATIONS; i++) {
  console.error(`[step ${i + 1}] Calling Claude...`);

  // Use streaming to avoid timeouts on long research sessions
  const stream = client.messages.stream({
    model: "claude-opus-4-7",
    max_tokens: 16_000,
    thinking: { type: "adaptive" },
    system: SYSTEM_PROMPT,
    tools: TOOL_DEFINITIONS,
    messages,
  });

  // Stream text output to stderr so the user sees progress
  stream.on("text", (text) => process.stderr.write(text));

  const response = await stream.finalMessage();
  messages.push({ role: "assistant", content: response.content });

  if (response.stop_reason === "end_turn") {
    for (const block of response.content) {
      if (block.type === "text") finalReport += block.text;
    }
    break;
  }

  if (response.stop_reason === "tool_use") {
    const toolResults: Anthropic.ToolResultBlockParam[] = [];

    for (const block of response.content) {
      if (block.type !== "tool_use") continue;

      const inputPreview = JSON.stringify(block.input).slice(0, 100);
      console.error(`  → ${block.name}(${inputPreview}${inputPreview.length === 100 ? "…" : ""})`);

      const result = await dispatchTool(block.name, block.input as Record<string, unknown>);

      // Show a compact result summary
      const preview = result.slice(0, 120).replace(/\n/g, " ");
      console.error(`    ✓ ${preview}${result.length > 120 ? "…" : ""}`);

      toolResults.push({
        type: "tool_result",
        tool_use_id: block.id,
        content: result,
      });
    }

    messages.push({ role: "user", content: toolResults });
    continue;
  }

  // Unexpected stop reason
  console.error(`[step ${i + 1}] Unexpected stop_reason: ${response.stop_reason}. Halting.`);
  break;
}

// ─── Output ───────────────────────────────────────────────────────────────────

if (!finalReport) {
  console.error("\nWarning: No final report generated. Check errors above.");
  process.exit(1);
}

// Print the report to stdout (can be piped)
process.stdout.write("\n" + finalReport + "\n");

if (outputFile) {
  writeFileSync(outputFile, finalReport);
  console.error(`\nReport saved to: ${outputFile}`);
}

console.error("\nDone.");
