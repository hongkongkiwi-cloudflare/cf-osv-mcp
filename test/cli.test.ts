import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_VERSION, type CliIO, runCli } from "../src/cli.js";

function createTestIO(overrides: Partial<CliIO> = {}): {
  io: Partial<CliIO>;
  stdout: () => string;
  stderr: () => string;
} {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (text) => {
        out += text;
      },
      stderr: (text) => {
        err += text;
      },
      readStdin: async () => "",
      readFile: async () => "",
      ...overrides,
    },
    stdout: () => out,
    stderr: () => err,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("cli", () => {
  it("prints usage on empty args, help, and --help", async () => {
    for (const args of [[], ["help"], ["--help"], ["-h"]]) {
      const { io, stdout, stderr } = createTestIO();
      const code = await runCli(args, io);
      expect(code).toBe(0);
      expect(stdout()).toContain("osv-mcp <command>");
      expect(stderr()).toBe("");
    }
  });

  it("prints version on -V and --version", async () => {
    for (const flag of ["-V", "--version"]) {
      const { io, stdout, stderr } = createTestIO();
      const code = await runCli([flag], io);
      expect(code).toBe(0);
      expect(stdout().trim()).toBe(`osv-mcp ${CLI_VERSION}`);
      expect(stderr()).toBe("");
    }
  });

  it("lists MCP tool schemas with tools command", async () => {
    const { io, stdout, stderr } = createTestIO();
    const code = await runCli(["tools"], io);
    expect(code).toBe(0);
    expect(stderr()).toBe("");
    const parsed = JSON.parse(stdout()) as Array<{ name: string }>;
    expect(parsed.map((t) => t.name)).toEqual([
      "query_vulnerability",
      "query_vulnerabilities_batch",
      "get_vulnerability",
    ]);
  });

  it("returns exit code 2 for unknown commands", async () => {
    const { io, stderr } = createTestIO();
    const code = await runCli(["bogus"], io);
    expect(code).toBe(2);
    expect(stderr()).toContain("Unknown command: bogus");
  });

  it("queries OSV by package, ecosystem, and version", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ vulns: [{ id: "GHSA-test-1" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { io, stdout, stderr } = createTestIO();
    const code = await runCli(
      ["query", "-p", "lodash", "-e", "npm", "-v", "4.17.20"],
      io,
    );
    expect(code).toBe(0);
    expect(stderr()).toBe("");
    expect(stdout()).toContain("GHSA-test-1");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.osv.dev/v1/query",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          version: "4.17.20",
          package: { name: "lodash", ecosystem: "npm" },
        }),
      }),
    );
  });

  it("supports inline --purl= syntax", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ vulns: [] }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { io, stdout } = createTestIO();
    const code = await runCli(["query", "--purl=pkg:npm/lodash@4.17.21"], io);
    expect(code).toBe(0);
    expect(JSON.parse(stdout())).toEqual({ vulns: [] });
  });

  it("returns exit code 1 when query validation fails", async () => {
    const { io, stderr } = createTestIO();
    const code = await runCli(
      ["query", "--commit", "abc123", "--version", "1.0.0"],
      io,
    );
    expect(code).toBe(1);
    expect(stderr()).toContain("Both commit and version cannot be specified");
  });

  it("returns exit code 2 for unknown query flags or missing values", async () => {
    const missing = createTestIO();
    expect(await runCli(["query", "--package"], missing.io)).toBe(2);
    expect(missing.stderr()).toContain("Missing value for --package");

    const unknown = createTestIO();
    expect(await runCli(["query", "--nope"], unknown.io)).toBe(2);
    expect(unknown.stderr()).toContain("Unknown option for query: --nope");
  });

  it("runs batch queries from inline --json array and object", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ results: [{ vulns: [] }] }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const arrayCase = createTestIO();
    expect(
      await runCli(
        [
          "batch",
          "--json",
          JSON.stringify([
            { package_name: "lodash", ecosystem: "npm", version: "4.17.20" },
          ]),
        ],
        arrayCase.io,
      ),
    ).toBe(0);
    expect(JSON.parse(arrayCase.stdout())).toEqual({
      results: [{ vulns: [] }],
    });

    const objectCase = createTestIO();
    expect(
      await runCli(
        [
          "batch",
          "--json",
          JSON.stringify({
            queries: [{ purl: "pkg:pypi/requests@2.31.0" }],
          }),
        ],
        objectCase.io,
      ),
    ).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("runs batch queries from --file and --stdin", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ results: [{ vulns: [] }] }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const payload = JSON.stringify([
      { package_name: "express", ecosystem: "npm" },
    ]);

    const fileCase = createTestIO({
      readFile: async (path) => {
        expect(path).toBe("queries.json");
        return payload;
      },
    });
    expect(await runCli(["batch", "-f", "queries.json"], fileCase.io)).toBe(0);

    const stdinCase = createTestIO({
      readStdin: async () => payload,
    });
    expect(await runCli(["batch", "--stdin"], stdinCase.io)).toBe(0);
  });

  it("validates batch input sources and JSON syntax", async () => {
    const none = createTestIO();
    expect(await runCli(["batch"], none.io)).toBe(2);

    const both = createTestIO();
    expect(await runCli(["batch", "--stdin", "--json", "[]"], both.io)).toBe(2);

    const badJson = createTestIO();
    expect(await runCli(["batch", "--json", "{bad"], badJson.io)).toBe(2);
    expect(badJson.stderr()).toContain("Invalid JSON input");

    const wrongShape = createTestIO();
    expect(await runCli(["batch", "--json", '{"foo":1}'], wrongShape.io)).toBe(
      2,
    );
  });

  it("fetches a vulnerability by positional ID or --id", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: "GHSA-35jh-r3h4-6jhm" }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const pos = createTestIO();
    expect(await runCli(["get", "GHSA-35jh-r3h4-6jhm"], pos.io)).toBe(0);
    expect(JSON.parse(pos.stdout())).toEqual({ id: "GHSA-35jh-r3h4-6jhm" });

    const flag = createTestIO();
    expect(await runCli(["get", "--id", "GHSA-35jh-r3h4-6jhm"], flag.io)).toBe(
      0,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.osv.dev/v1/vulns/GHSA-35jh-r3h4-6jhm",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("surfaces OSV HTTP errors with exit code 1", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("server error", { status: 500 })),
    );

    const { io, stderr } = createTestIO();
    const code = await runCli(["get", "GHSA-missing"], io);
    expect(code).toBe(1);
    expect(stderr()).toContain("500");
  });
});
