import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

type ToolResult = {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: {
        exit_code: number | string | null;
        stdout: string;
        stderr: string;
        error: string | null;
        timed_out: boolean;
        stdout_truncated: boolean;
        stderr_truncated: boolean;
    };
};

describe("built server stdio end-to-end", () => {
    let client: Client;
    let transport: StdioClientTransport;

    beforeAll(async () => {
        transport = new StdioClientTransport({
            command: process.execPath,
            args: [path.resolve("build/index.js")],
            env: process.env as Record<string, string>,
            stderr: "pipe",
        });
        client = new Client({ name: "stdio-e2e", version: "1.0.0" });
        await client.connect(transport);
    });

    afterAll(async () => {
        await client?.close();
    });

    async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
        return await client.callTool({ name, arguments: args }) as ToolResult;
    }

    const whoami = async () => {
        const result = await call("run_executable", {
            argv: process.platform === "win32" ? ["whoami.exe"] : ["whoami"],
        });
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout.trim()).toMatch(/\S/);
        if (process.platform === "win32") {
            expect(result.structuredContent!.stdout).toContain("\\");
        }
        return result.structuredContent!.stdout.trim();
    };

    test("initializes with concise instructions and advertises both command modes", async () => {
        const result = await client.listTools();
        expect(result.tools.map((tool) => tool.name)).toEqual(["run_shell_command", "run_executable"]);
        expect(result.tools[0].inputSchema.required).toEqual(["command_line"]);
        expect(result.tools[1].inputSchema.required).toEqual(["argv"]);
    });

    test("captures external command output through the default shell", async () => {
        const expected = await whoami();
        const result = await call("run_shell_command", {
            command_line: process.platform === "win32" ? "whoami" : "whoami",
        });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout.trim()).toBe(expected);
    });

    test("runs a basic shell command with its full text", async () => {
        const result = await call("run_shell_command", { command_line: "echo hello world" });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout.trim()).toBe("hello world");
    });

    test("covers platform identity and home environment through the shell", async () => {
        const identity = await call("run_shell_command", {
            command_line: process.platform === "win32" ? "hostname" : "uname",
        });
        expect(identity.structuredContent?.exit_code).toBe(0);
        expect(identity.structuredContent?.stdout.trim()).toMatch(/\S/);

        const home = await call("run_shell_command", {
            command_line: process.platform === "win32" ? "echo %USERPROFILE%" : "echo $HOME",
        });
        expect(home.structuredContent?.exit_code).toBe(0);
        expect(home.structuredContent?.stdout.trim()).toBe(
            process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME,
        );
    });

    test("captures external output through nested commands, redirects, and pipelines", async () => {
        if (process.platform !== "win32") return;
        const expected = await whoami();
        const commands = [
            "cmd /c whoami",
            "whoami 2>&1",
            "whoami | findstr /i \\",
            "%SystemRoot%\\System32\\whoami.exe",
            `whoami > %TEMP%\\mcp-commands-e2e-${process.pid}.txt & type %TEMP%\\mcp-commands-e2e-${process.pid}.txt`,
        ];
        for (const command_line of commands) {
            const result = await call("run_shell_command", { command_line });
            expect(result.structuredContent?.exit_code).toBe(0);
            expect(result.structuredContent?.stdout.toLowerCase()).toContain(expected.toLowerCase());
        }
        const echoRedirect = await call("run_shell_command", {
            command_line: `echo hi > %TEMP%\\mcp-commands-echo-${process.pid}.txt & type %TEMP%\\mcp-commands-echo-${process.pid}.txt`,
        });
        expect(echoRedirect.structuredContent?.stdout.toLowerCase()).toContain("hi");
        const redirectedPath = path.join(process.env.TEMP!, `mcp-commands-e2e-${process.pid}.txt`);
        try {
            expect(fs.statSync(redirectedPath).size).toBeGreaterThan(0);
        } finally {
            fs.rmSync(redirectedPath, { force: true });
        }
    });

    test("captures representative Windows external utilities through both modes", async () => {
        if (process.platform !== "win32") return;
        const expectedUser = await whoami();
        const direct = await call("run_executable", { argv: ["cmd.exe", "/c", "whoami"] });
        expect(direct.structuredContent?.stdout.trim()).toBe(expectedUser);

        const directHostname = await call("run_executable", { argv: ["hostname.exe"] });
        expect(directHostname.structuredContent?.stdout.trim().toLowerCase()).toBe(os.hostname().toLowerCase());
        const directPing = await call("run_executable", { argv: ["ping.exe", "-n", "1", "127.0.0.1"] });
        expect(directPing.structuredContent?.exit_code).toBe(0);
        expect(directPing.structuredContent?.stdout.toLowerCase()).toContain("reply from 127.0.0.1");
        const directTasklist = await call("run_executable", { argv: ["tasklist.exe"] });
        expect(directTasklist.structuredContent?.exit_code).toBe(0);
        expect(directTasklist.structuredContent?.stdout.trim()).toMatch(/\S/);

        const exit = await call("run_shell_command", { command_line: "cmd /c exit 7" });
        expect(exit.isError).toBe(true);
        const powershellWhoami = await call("run_executable", {
            argv: ["powershell.exe", "-NoProfile", "-Command", "whoami"],
        });
        expect(powershellWhoami.structuredContent?.stdout.trim()).toMatch(/\\/);
        const processCount = await call("run_executable", {
            argv: ["powershell.exe", "-NoProfile", "-Command", "(Get-Process).Count"],
        });
        expect(Number(processCount.structuredContent?.stdout.trim())).toBeGreaterThan(0);
        expect(exit.structuredContent?.exit_code).toBe(7);

        const hostname = await call("run_shell_command", { command_line: "hostname" });
        expect(hostname.structuredContent?.stdout.trim().toLowerCase()).toBe(os.hostname().toLowerCase());

        const located = await call("run_shell_command", { command_line: "where whoami" });
        expect(located.structuredContent?.stdout.trim().toLowerCase()).toMatch(/whoami\.exe$/);

        const ping = await call("run_shell_command", { command_line: "ping -n 1 127.0.0.1" });
        expect(ping.structuredContent?.exit_code).toBe(0);
        expect(ping.structuredContent?.stdout.toLowerCase()).toContain("reply from 127.0.0.1");
        const invalidHost = await call("run_executable", {
            argv: ["cmd.exe", "/c", "ping", "-n", "1", "nope.invalid"],
            timeout_ms: 10_000,
        });
        expect(invalidHost.isError).toBe(true);
        expect(invalidHost.structuredContent?.exit_code).not.toBe(0);
        expect(`${invalidHost.structuredContent?.stdout}${invalidHost.structuredContent?.stderr}`).toMatch(/could not find host|could not find|request timed out|Ping request/i);

        const tasks = await call("run_shell_command", {
            command_line: 'tasklist /fi "imagename eq node.exe"',
        });
        expect(tasks.structuredContent?.stdout.toLowerCase()).toContain("node.exe");
        const forF = await call("run_shell_command", {
            command_line: 'for /f "delims=" %i in (\'whoami\') do @echo %i',
        });
        expect(forF.structuredContent?.exit_code).toBe(0);
        expect(forF.structuredContent?.stdout.trim()).toBe(expectedUser);
        expect((await call("run_shell_command", { command_line: "set USERNAME" })).structuredContent?.stdout.toLowerCase()).toContain("username=");
        expect((await call("run_shell_command", { command_line: "ver" })).structuredContent?.stdout).toContain("Microsoft Windows");

        const spacedPath = await call("run_executable", {
            argv: ["cmd.exe", "/c", "dir", "C:\\Program Files"],
        });
        expect(spacedPath.structuredContent?.exit_code).toBe(0);
        expect(spacedPath.structuredContent?.stdout).toMatch(/Program Files/i);

        const trailingSlashPath = await call("run_executable", {
            argv: ["cmd.exe", "/c", "dir", `${process.env.TEMP}\\`],
        });
        expect(trailingSlashPath.structuredContent?.exit_code).toBe(0);
        expect(trailingSlashPath.structuredContent?.stdout.toLowerCase()).toContain(process.env.TEMP!.toLowerCase());
        const echoArg = await call("run_executable", { argv: ["cmd.exe", "/c", "echo", "a b & c"] });
        expect(echoArg.structuredContent?.exit_code).toBe(0);
        // Node quotes this argument for cmd.exe; cmd's echo builtin preserves those quotes.
        expect(echoArg.structuredContent?.stdout.trim()).toBe('"a b & c"');
        const nested = await call("run_executable", {
            argv: [process.execPath, "-e", "const r=require('child_process').spawnSync('cmd.exe',['/c','whoami'],{encoding:'utf8'});process.stdout.write(r.stdout)"],
        });
        expect(nested.structuredContent?.stdout.trim()).toBe(expectedUser);
    }, 20_000);

    test("expands the server process environment in the Windows shell", async () => {
        if (process.platform !== "win32") return;
        const envResult = await call("run_executable", {
            argv: [process.execPath, "-e", "process.stdout.write(JSON.stringify(process.env))"],
        });
        const childEnv = JSON.parse(envResult.structuredContent!.stdout) as Record<string, string>;
        const names = ["COMPUTERNAME", "USERDOMAIN", "SystemRoot", "USERNAME"];
        const present = names.filter((name) => childEnv[name]);
        expect(present.length).toBeGreaterThan(0);
        const result = await call("run_shell_command", {
            command_line: `echo ${present.map((name) => `%${name}%`).join(" ")}`,
        });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout).not.toMatch(/%[^%]+%/);
        for (const name of present) {
            expect(result.structuredContent?.stdout.toLowerCase()).toContain(childEnv[name]!.toLowerCase());
        }
    });

    test("runs PowerShell through direct argv and preserves output and exit status", async () => {
        if (process.platform !== "win32") return;
        const output = await call("run_executable", {
            argv: ["powershell.exe", "-NoProfile", "-Command", "Write-Output ps-ok"],
        });
        expect(output.structuredContent?.stdout).toContain("ps-ok");
        const exit = await call("run_executable", {
            argv: ["powershell.exe", "-NoProfile", "-Command", "exit 5"],
        });
        expect(exit.structuredContent?.exit_code).toBe(5);
        expect(exit.isError).toBe(true);
        const stderr = await call("run_executable", {
            argv: ["powershell.exe", "-NoProfile", "-Command", "Write-Error boom; exit 3"],
        });
        expect(stderr.structuredContent?.exit_code).toBe(3);
        expect(stderr.structuredContent?.stderr.toLowerCase()).toContain("boom");
        const optionalPwsh = await call("run_executable", {
            argv: ["pwsh", "-NoProfile", "-Command", "Write-Output ok"],
        });
        if (!optionalPwsh.isError) expect(optionalPwsh.structuredContent?.stdout).toContain("ok");
    });

    test("keeps argv arguments literal, including spaces and shell metacharacters", async () => {
        const result = await call("run_executable", {
            argv: [process.execPath, "-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", "a b", 'c"d', "e&f"],
        });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout).toBe('["a b","c\\\"d","e&f"]');
    });

    test("preserves command, cwd, stdin, and legacy run_process behavior", async () => {
        const legacyShell = await call("run_process", {
            command_line: process.platform === "win32" ? "echo legacy-shell" : "echo legacy-shell",
        });
        expect(legacyShell.structuredContent?.exit_code).toBe(0);
        expect(legacyShell.structuredContent?.stdout.trim()).toBe("legacy-shell");

        const result = await call("run_process", {
            argv: [process.execPath, "-e", "process.stdout.write(process.cwd()+'|'+require('fs').readFileSync(0,'utf8'))"],
            cwd: process.cwd(),
            stdin_text: "stdio-e2e",
        });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout).toBe(`${process.cwd()}|stdio-e2e`);
    });

    test("reports direct executable failures and preserves the exit code", async () => {
        const result = await call("run_executable", {
            argv: process.platform === "win32"
                ? ["powershell.exe", "-NoProfile", "-Command", "exit 5"]
                : [process.execPath, "-e", "process.exit(5)"],
        });
        expect(result.isError).toBe(true);
        expect(result.structuredContent?.exit_code).toBe(5);
    });

    test("handles absent stdin without leaving a reader blocked", async () => {
        const result = await call("run_executable", {
            argv: [process.execPath, "-e", "process.stdin.on('data',()=>{});process.stdin.on('end',()=>process.stdout.write('closed'))"],
            timeout_ms: 3000,
        });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout).toBe("closed");
    });

    test("passes supplied stdin to a directly launched executable", async () => {
        const result = await call("run_executable", {
            argv: [process.execPath, "-e", "process.stdout.write(require('fs').readFileSync(0,'utf8').toUpperCase())"],
            stdin_text: "hello",
        });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout).toBe("HELLO");
    });

    test("feeds shell sort and Windows findstr from supplied stdin", async () => {
        const sorted = await call("run_shell_command", {
            command_line: "sort",
            stdin_text: "b\r\na",
        });
        expect(sorted.structuredContent?.exit_code).toBe(0);
        expect(sorted.structuredContent?.stdout.trim().split(/\r?\n/)).toEqual(["a", "b"]);

        if (process.platform === "win32") {
            const found = await call("run_executable", {
                argv: ["findstr.exe", "/R", "/N", ".*"],
                stdin_text: "a\r\nb\r\n",
            });
            expect(found.structuredContent?.exit_code).toBe(0);
            expect(found.structuredContent?.stdout).toContain("a");
            expect(found.structuredContent?.stdout).toContain("b");
        }
    });

    test("returns Windows invalid-drive and missing-command failures as tool results", async () => {
        if (process.platform !== "win32") return;
        const invalidDrive = await call("run_shell_command", { command_line: "cd Z:\\nope" });
        expect(invalidDrive.isError).toBe(true);
        expect(invalidDrive.structuredContent?.exit_code).toBe(1);
        expect(`${invalidDrive.structuredContent?.stdout}${invalidDrive.structuredContent?.stderr}`.toLowerCase()).toContain("cannot find the drive");

        const missingExe = await call("run_executable", { argv: ["definitely-not-a-program"] });
        expect(missingExe.isError).toBe(true);
        expect(missingExe.structuredContent?.error).toMatch(/not found|enoent|cannot find/i);

        const missingShellCommand = await call("run_shell_command", { command_line: "definitely-not-a-program" });
        expect(missingShellCommand.isError).toBe(true);
        expect(missingShellCommand.structuredContent?.exit_code).not.toBe(0);
        expect(missingShellCommand.structuredContent?.stderr.toLowerCase()).toContain("not recognized");
    }, 10_000);

    test("keeps concurrent requests isolated", async () => {
        const expected = await whoami();
        const results = await Promise.all(Array.from({ length: 20 }, () => call("run_shell_command", { command_line: "whoami" })));
        for (const result of results) {
            expect(result.structuredContent?.exit_code).toBe(0);
            expect(result.structuredContent?.stdout.trim()).toBe(expected);
        }
    });

    test("returns output for 100 sequential fast shell calls", async () => {
        jest.setTimeout(60_000);
        for (let i = 0; i < 100; i++) {
            const result = await call("run_shell_command", {
                command_line: process.platform === "win32" ? "echo x" : "echo x",
            });
            expect(result.structuredContent?.exit_code).toBe(0);
            expect(result.structuredContent?.stdout.trim()).toBe("x");
        }
    }, 60_000);

    test("keeps an explicit empty stdout block for commands that produce no output", async () => {
        if (process.platform !== "win32") return;
        const result = await call("run_shell_command", { command_line: "cmd /c type nul" });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout).toBe("");
        const text = result.content?.find((item) => item.type === "text")?.text ?? "";
        expect(text).toContain("STDOUT:\n");
    });

    test("preserves partial output when a command times out", async () => {
        const result = await call("run_executable", {
            argv: [process.execPath, "-e", "process.stdout.write('before-timeout');setInterval(()=>{},1000)"],
            timeout_ms: 500,
        });
        expect(result.structuredContent?.timed_out).toBe(true);
        expect(result.structuredContent?.stdout).toContain("before-timeout");
    }, 5000);

    test("captures whoami output for 100 sequential calls", async () => {
        jest.setTimeout(60_000);
        for (let i = 0; i < 100; i++) {
            const result = await call("run_shell_command", { command_line: "whoami" });
            expect(result.structuredContent?.exit_code).toBe(0);
            expect(result.structuredContent?.stdout.trim()).toMatch(/\S/);
        }
    }, 60_000);

    test("captures direct whoami output for 100 sequential calls", async () => {
        jest.setTimeout(60_000);
        for (let i = 0; i < 100; i++) {
            await whoami();
        }
    }, 60_000);

    test("times out a command and successfully handles the next request", async () => {
        const started = Date.now();
        const timeout = await call("run_executable", {
            argv: process.platform === "win32"
                ? ["ping.exe", "-n", "30", "127.0.0.1"]
                : ["sh", "-c", "sleep 30"],
            timeout_ms: 1000,
        });
        expect(timeout.structuredContent?.timed_out).toBe(true);
        expect(Date.now() - started).toBeLessThan(5000);
        const next = await call("run_shell_command", {
            command_line: process.platform === "win32" ? "echo alive" : "echo alive",
        });
        expect(next.structuredContent?.stdout.trim()).toBe("alive");
    }, 10_000);

    test("times out a shell process tree on Windows", async () => {
        if (process.platform !== "win32") return;
        const timeout = await call("run_shell_command", {
            command_line: "ping -n 30 127.0.0.1",
            timeout_ms: 1000,
        });
        expect(timeout.structuredContent?.timed_out).toBe(true);
        const processes = await call("run_executable", {
            argv: ["tasklist.exe", "/fi", "imagename eq ping.exe", "/fo", "csv", "/nh"],
        });
        expect(processes.structuredContent?.stdout.toLowerCase()).not.toContain("ping.exe");
    }, 10_000);

    test("bounds simultaneous stdout and stderr and reports truncation", async () => {
        const result = await call("run_executable", {
            argv: [process.execPath, "-e", "for(let i=0;i<5000;i++){process.stdout.write('o'.repeat(1000));process.stderr.write('e'.repeat(1000))}"],
            timeout_ms: 10_000,
        });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout).toHaveLength(1_048_576);
        expect(result.structuredContent?.stderr).toHaveLength(1_048_576);
        expect(result.structuredContent?.stdout_truncated).toBe(true);
        expect(result.structuredContent?.stderr_truncated).toBe(true);
        const text = result.content?.find((item) => item.type === "text")?.text ?? "";
        expect(text).toContain("STDOUT was truncated at the 1 MiB output limit.");
        expect(text).toContain("STDERR was truncated at the 1 MiB output limit.");
    }, 15_000);

    test("applies cwd and reports an invalid cwd without hanging", async () => {
        const directory = fs.mkdtempSync(path.join(tmpdir(), "mcp-commands-cwd-"));
        try {
            const result = await call("run_executable", {
                argv: [process.execPath, "-e", "process.stdout.write(process.cwd())"],
                cwd: directory,
            });
            expect(result.structuredContent?.stdout).toBe(directory);
            if (process.platform === "win32") {
                const cmdCwd = await call("run_executable", {
                    argv: ["cmd.exe", "/c", "cd"],
                    cwd: directory,
                });
                expect(path.resolve(cmdCwd.structuredContent!.stdout.trim()).toLowerCase()).toBe(directory.toLowerCase());
            }
            const defaultCwd = await call("run_executable", {
                argv: [process.execPath, "-e", "process.stdout.write(process.cwd())"],
            });
            expect(defaultCwd.structuredContent?.stdout).toBe(process.cwd());
            if (process.platform === "win32") {
                const cmdDefaultCwd = await call("run_executable", { argv: ["cmd.exe", "/c", "cd"] });
                expect(path.resolve(cmdDefaultCwd.structuredContent!.stdout.trim()).toLowerCase()).toBe(process.cwd().toLowerCase());
            }
            const invalid = await call("run_executable", {
                argv: [process.execPath, "-e", ""],
                cwd: path.join(directory, "missing"),
            });
            expect(invalid.isError).toBe(true);
            expect(invalid.structuredContent?.error).toMatch(/ENOENT|not found|no such/i);
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    test("does not leak request output across concurrent calls", async () => {
        const results = await Promise.all(Array.from({ length: 20 }, (_, i) => call("run_executable", {
            argv: [process.execPath, "-e", "process.stdout.write(process.argv[1])", `request-${i}`],
        })));
        expect(results.map((result) => result.structuredContent?.stdout)).toEqual(
            Array.from({ length: 20 }, (_, i) => `request-${i}`),
        );
    });

    test("returns a clear validation error for malformed arguments", async () => {
        const result = await call("run_executable", { argv: [] });
        expect(result.isError).toBe(true);
        expect(result.content?.[0]).toBeDefined();
        const emptyShell = await call("run_shell_command", { command_line: "" });
        expect(emptyShell.isError).toBe(true);
        const mixed = await call("run_shell_command", { command_line: "echo x", argv: ["whoami"] });
        expect(mixed.isError).toBe(true);
        const missing = await call("run_shell_command", {});
        expect(missing.isError).toBe(true);
        const nulCommand = await call("run_shell_command", { command_line: "echo\0broken" });
        expect(nulCommand.isError).toBe(true);
        expect(nulCommand.content?.[0]?.text).toMatch(/NUL/i);
        const nulArg = await call("run_executable", { argv: [process.execPath, "bad\0arg"] });
        expect(nulArg.isError).toBe(true);
        expect(nulArg.content?.[0]?.text).toMatch(/NUL/i);
        const nulCwd = await call("run_executable", { argv: [process.execPath], cwd: "bad\0cwd" });
        expect(nulCwd.isError).toBe(true);
        expect(nulCwd.content?.[0]?.text).toMatch(/NUL/i);
    });

    test("keeps Unicode command output as text without crashing", async () => {
        const result = await call("run_shell_command", {
            command_line: process.platform === "win32" ? "echo தமிழ் héllo" : "printf 'தமிழ் héllo\\n'",
        });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(typeof result.structuredContent?.stdout).toBe("string");
        expect(result.structuredContent?.stdout).toMatch(/\S/);
        expect(result.structuredContent?.timed_out).toBe(false);
    });

    test("preserves UTF-8 Unicode written by a directly launched executable", async () => {
        const result = await call("run_executable", {
            argv: [process.execPath, "-e", "process.stdout.write('தமிழ் héllo')"],
        });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout).toBe("தமிழ் héllo");
    });

    test("decodes a UTF-8 character split across child output chunks", async () => {
        const result = await call("run_executable", {
            argv: [process.execPath, "-e", "const b=Buffer.from('🙂');process.stdout.write(b.subarray(0,2));setTimeout(()=>process.stdout.write(b.subarray(2)),10)"],
        });
        expect(result.structuredContent?.exit_code).toBe(0);
        expect(result.structuredContent?.stdout).toBe("🙂");
    });

    test("does not depend on a fixed Windows hostname or username", async () => {
        expect(os.hostname()).toMatch(/\S/);
        await whoami();
    });
});
