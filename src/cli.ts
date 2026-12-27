#!/usr/bin/env node
import { readFile as fsReadFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { errorMessage, isRecord } from "./guards.js";
import { TOOL_DEFINITIONS, runTool } from "./tools.js";

export const CLI_VERSION = "1.0.0";

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  readStdin: () => Promise<string>;
  readFile: (path: string) => Promise<string>;
}

const DEFAULT_IO: CliIO = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
  readStdin: async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(
        typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk),
      );
    }
    return Buffer.concat(chunks).toString("utf8");
  },
  readFile: (path) => fsReadFile(path, "utf8"),
};

const USAGE = `osv-mcp — Query OSV.dev for open-source package vulnerabilities

Usage:
  osv-mcp <command> [options]

Commands:
  query   Query vulnerabilities for a package, purl, or git commit
  batch   Query vulnerabilities for multiple packages/commits from JSON
  get     Get full details for a vulnerability ID (OSV, GHSA, CVE)
  tools   Print MCP tool schemas as JSON
  help    Show this help message

Options:
  -h, --help      Show help
  -V, --version   Show version

Examples:
  osv-mcp query --package lodash --ecosystem npm --version 4.17.20
  osv-mcp query --purl pkg:npm/lodash@4.17.20
  osv-mcp query --commit 6879efc2c1596d11a6a6ad296f80063b558d5e0f
  osv-mcp batch --json '[{"package_name":"lodash","ecosystem":"npm","version":"4.17.20"}]'
  osv-mcp batch --file queries.json
  osv-mcp get GHSA-35jh-r3h4-6jhm
`;

const QUERY_USAGE = `Usage:
  osv-mcp query [options]

Options:
  -p, --package <name>      Package name (requires --ecosystem)
  -e, --ecosystem <name>    Package ecosystem (e.g. npm, PyPI, Go, crates.io)
  -v, --version <version>   Package version (cannot be combined with --commit)
      --purl <purl>         Package URL (cannot be combined with --package/--ecosystem)
  -c, --commit <hash>       Git commit hash (cannot be combined with --version)
  -h, --help                Show help
`;

const BATCH_USAGE = `Usage:
  osv-mcp batch (--file <path> | --json <json> | --stdin)

Options:
  -f, --file <path>   Path to JSON file (use '-' for stdin)
      --json <json>   Inline JSON array of queries or {"queries": [...]}
      --stdin         Read JSON from stdin
  -h, --help          Show help
`;

const GET_USAGE = `Usage:
  osv-mcp get <id>
  osv-mcp get --id <id>

Options:
      --id <id>   OSV vulnerability ID (e.g. GHSA-35jh-r3h4-6jhm, CVE-2021-23337)
  -h, --help      Show help
`;

function nextOptionValue(
  args: string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } | { error: string } {
  const value = args[index + 1];
  if (value === undefined) {
    return { error: `Missing value for ${flag}` };
  }
  return { value, nextIndex: index + 1 };
}

function splitInlineOption(arg: string): { flag: string; inline?: string } {
  if (arg.startsWith("--")) {
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      return { flag: arg.slice(0, eq), inline: arg.slice(eq + 1) };
    }
  }
  return { flag: arg };
}

async function handleQuery(args: string[], io: CliIO): Promise<number> {
  const toolArgs: Record<string, unknown> = {};

  for (let i = 0; i < args.length; i += 1) {
    const raw = args[i];
    if (raw === undefined) {
      continue;
    }
    const { flag, inline } = splitInlineOption(raw);

    if (flag === "-h" || flag === "--help") {
      io.stdout(QUERY_USAGE);
      return 0;
    }

    let key: string | undefined;
    switch (flag) {
      case "-p":
      case "--package":
      case "--package-name":
      case "--package_name":
        key = "package_name";
        break;
      case "-e":
      case "--ecosystem":
        key = "ecosystem";
        break;
      case "-v":
      case "--version":
        key = "version";
        break;
      case "--purl":
        key = "purl";
        break;
      case "-c":
      case "--commit":
        key = "commit";
        break;
      default:
        io.stderr(`Unknown option for query: ${raw}\n`);
        return 2;
    }

    if (inline !== undefined) {
      toolArgs[key] = inline;
    } else {
      const next = nextOptionValue(args, i, flag);
      if ("error" in next) {
        io.stderr(`${next.error}\n`);
        return 2;
      }
      toolArgs[key] = next.value;
      i = next.nextIndex;
    }
  }

  return invokeTool("query_vulnerability", toolArgs, io);
}

async function handleBatch(args: string[], io: CliIO): Promise<number> {
  let filePath: string | undefined;
  let inlineJson: string | undefined;
  let useStdin = false;

  for (let i = 0; i < args.length; i += 1) {
    const raw = args[i];
    if (raw === undefined) {
      continue;
    }
    const { flag, inline } = splitInlineOption(raw);

    if (flag === "-h" || flag === "--help") {
      io.stdout(BATCH_USAGE);
      return 0;
    }

    if (flag === "--stdin") {
      useStdin = true;
      continue;
    }

    if (flag === "-f" || flag === "--file") {
      if (inline !== undefined) {
        filePath = inline;
      } else {
        const next = nextOptionValue(args, i, flag);
        if ("error" in next) {
          io.stderr(`${next.error}\n`);
          return 2;
        }
        filePath = next.value;
        i = next.nextIndex;
      }
      continue;
    }

    if (flag === "--json") {
      if (inline !== undefined) {
        inlineJson = inline;
      } else {
        const next = nextOptionValue(args, i, flag);
        if ("error" in next) {
          io.stderr(`${next.error}\n`);
          return 2;
        }
        inlineJson = next.value;
        i = next.nextIndex;
      }
      continue;
    }

    io.stderr(`Unknown option for batch: ${raw}\n`);
    return 2;
  }

  const sources =
    Number(filePath !== undefined) +
    Number(inlineJson !== undefined) +
    Number(useStdin);

  if (sources === 0) {
    io.stderr("Provide one of --file <path>, --json <json>, or --stdin\n");
    return 2;
  }
  if (sources > 1) {
    io.stderr("Provide only one of --file, --json, or --stdin\n");
    return 2;
  }

  let rawText: string;
  try {
    if (inlineJson !== undefined) {
      rawText = inlineJson;
    } else if (useStdin || filePath === "-") {
      rawText = await io.readStdin();
    } else if (filePath !== undefined) {
      rawText = await io.readFile(filePath);
    } else {
      rawText = "";
    }
  } catch (error) {
    io.stderr(`Failed to read batch input: ${errorMessage(error)}\n`);
    return 1;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    io.stderr(`Invalid JSON input: ${errorMessage(error)}\n`);
    return 2;
  }

  let queries: unknown;
  if (Array.isArray(parsed)) {
    queries = parsed;
  } else if (isRecord(parsed) && "queries" in parsed) {
    queries = parsed.queries;
  } else {
    io.stderr(
      'Batch JSON must be an array of query objects or {"queries": [...]}\n',
    );
    return 2;
  }

  return invokeTool("query_vulnerabilities_batch", { queries }, io);
}

async function handleGet(args: string[], io: CliIO): Promise<number> {
  let id: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const raw = args[i];
    if (raw === undefined) {
      continue;
    }
    const { flag, inline } = splitInlineOption(raw);

    if (flag === "-h" || flag === "--help") {
      io.stdout(GET_USAGE);
      return 0;
    }

    if (flag === "--id") {
      if (inline !== undefined) {
        id = inline;
      } else {
        const next = nextOptionValue(args, i, flag);
        if ("error" in next) {
          io.stderr(`${next.error}\n`);
          return 2;
        }
        id = next.value;
        i = next.nextIndex;
      }
      continue;
    }

    if (raw.startsWith("-")) {
      io.stderr(`Unknown option for get: ${raw}\n`);
      return 2;
    }

    if (id !== undefined) {
      io.stderr(`Unexpected positional argument: ${raw}\n`);
      return 2;
    }
    id = raw;
  }

  return invokeTool("get_vulnerability", id !== undefined ? { id } : {}, io);
}

async function invokeTool(
  name: string,
  args: Record<string, unknown>,
  io: CliIO,
): Promise<number> {
  const result = await runTool(name, args);
  if (!result) {
    io.stderr(`Unknown tool: ${name}\n`);
    return 1;
  }
  if (result.isError) {
    io.stderr(`${result.text}\n`);
    return 1;
  }
  io.stdout(`${result.text}\n`);
  return 0;
}

export async function runCli(
  argv: string[],
  ioOverrides: Partial<CliIO> = {},
): Promise<number> {
  const io: CliIO = { ...DEFAULT_IO, ...ioOverrides };
  const [command, ...rest] = argv;

  if (
    command === undefined ||
    command === "help" ||
    command === "-h" ||
    command === "--help"
  ) {
    io.stdout(USAGE);
    return 0;
  }

  if (command === "-V" || command === "--version") {
    io.stdout(`osv-mcp ${CLI_VERSION}\n`);
    return 0;
  }

  switch (command) {
    case "query":
    case "query_vulnerability":
    case "q":
      return handleQuery(rest, io);
    case "batch":
    case "query_vulnerabilities_batch":
    case "b":
      return handleBatch(rest, io);
    case "get":
    case "get_vulnerability":
    case "g":
      return handleGet(rest, io);
    case "tools":
      io.stdout(`${JSON.stringify(TOOL_DEFINITIONS, null, 2)}\n`);
      return 0;
    default:
      io.stderr(`Unknown command: ${command}\n\n${USAGE}`);
      return 2;
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(`Fatal error: ${errorMessage(error)}\n`);
      process.exitCode = 1;
    });
}
