// TODO cleanup exec usages once spawn is ready
import { spawn, SpawnOptions } from "child_process";
import { performance } from "perf_hooks";
import { StringDecoder } from "string_decoder";
import { is_verbose, verbose_log } from "./logging.js";
import { resultFor } from "./messages.js";
import { errorResult } from "./messages.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type SpawnResult = {
    // this is basically ExecException except I want my own type for it...
    //   b/c I want this to represent all results
    //   ... by the way throws put stdout/stderr on the error "result" object
    //       hence I am replicating that here and in my promise reject calls
    stdout: string;
    stderr: string;

    code?: number | string;
    signal?: NodeJS.Signals | undefined;
    timedOut?: boolean;
    stdoutTruncated?: boolean;
    stderrTruncated?: boolean;
};

export type SpawnFailure = SpawnResult & {
    // ONLY on errors:
    message?: string; // FYI redundant b/c message ~= `Command failed: ${cmd}\n${stderr}\n`
    killed?: boolean;
};

export type SpawnPromise = Promise<CallToolResult> & { pid?: number };

function killWindowsProcessTree(pid: number, onFailure: () => void): void {
    const killer = spawn(
        "taskkill.exe",
        ["/PID", String(pid), "/T", "/F"],
        { stdio: "ignore", windowsHide: true, shell: false },
    );
    killer.once("error", onFailure);
    killer.once("close", (code) => {
        if (code !== 0) onFailure();
    });
}

/**
 * Raw arguments passed to {@link runProcess}. Historically this was a loose
 * {@link Record} but we now expose a typed helper for safer access.
 */
export type RunProcessArgs = Record<string, unknown>;

/**
 * Helper class that provides typed getters for the keys accepted by
 * {@link runProcess}. It wraps a {@link RunProcessArgs} object and casts the
 * values to the expected runtime types.
 */
export class RunProcessArgsHelper {
    private readonly raw: RunProcessArgs;

    constructor(raw: RunProcessArgs) {
        this.raw = raw ?? {};
    }

    /** Working directory – string if supplied, otherwise undefined */
    get cwd(): string | undefined {
        const v = this.raw.cwd;
        return typeof v === "string" ? v : undefined;
    }

    /** Text to write to STDIN – string if supplied, otherwise undefined */
    get stdin_text(): string | undefined {
        const v = this.raw.stdin_text;
        return typeof v === "string" ? v : undefined;
    }

    /** Shell command line – string if supplied, otherwise undefined */
    get commandLine(): string | undefined {
        const v = this.raw.command_line;
        return typeof v === "string" ? v : undefined;
    }

    /** Executable argv – array of strings if supplied, otherwise undefined */
    get argv(): string[] | undefined {
        const v = this.raw.argv;
        if (!Array.isArray(v) || !v.every((item) => typeof item === "string")) return undefined;
        return v as string[];
    }

    /** Timeout in milliseconds – defaults to 30_000 */
    get timeoutMs(): number {
        const v = this.raw.timeout_ms;
        return v === undefined ? 30_000 : v as number;
    }

    get validationError(): string | undefined {
        const allowedKeys = new Set(["command_line", "argv", "cwd", "stdin_text", "timeout_ms"]);
        const unknownKey = Object.keys(this.raw).find((key) => !allowedKeys.has(key));
        if (unknownKey) return `Unknown argument '${unknownKey}'.`;

        const hasCommandLine = Object.prototype.hasOwnProperty.call(this.raw, "command_line");
        const hasArgv = Object.prototype.hasOwnProperty.call(this.raw, "argv");
        if (hasCommandLine && hasArgv) return "Cannot pass both 'command_line' and 'argv'. Use one or the other.";
        if (hasCommandLine && typeof this.raw.command_line !== "string") return "'command_line' must be a string.";
        if (hasCommandLine && (this.raw.command_line as string).length === 0) return "'command_line' must not be empty.";
        if (hasCommandLine && (this.raw.command_line as string).includes("\0")) return "'command_line' must not contain NUL characters.";
        if (hasArgv && !Array.isArray(this.raw.argv)) return "'argv' must be an array of strings.";
        if (hasArgv && !(this.raw.argv as unknown[]).every((item) => typeof item === "string")) {
            return "Every item in 'argv' must be a string.";
        }
        if (hasArgv && (this.raw.argv as string[]).some((item) => item.includes("\0"))) return "'argv' items must not contain NUL characters.";
        if (hasArgv && (this.raw.argv as unknown[]).length === 0) return "'argv' must contain an executable at index 0.";
        if (hasArgv && (this.raw.argv as string[])[0].length === 0) return "'argv[0]' must name an executable.";
        if (!hasCommandLine && !hasArgv) return "Provide exactly one of 'command_line' or 'argv'.";
        if (this.raw.cwd !== undefined && typeof this.raw.cwd !== "string") return "'cwd' must be a string.";
        if (typeof this.raw.cwd === "string" && this.raw.cwd.length === 0) return "'cwd' must not be empty.";
        if (typeof this.raw.cwd === "string" && this.raw.cwd.includes("\0")) return "'cwd' must not contain NUL characters.";
        if (this.raw.stdin_text !== undefined && typeof this.raw.stdin_text !== "string") return "'stdin_text' must be a string.";
        if (this.raw.timeout_ms !== undefined && (
            typeof this.raw.timeout_ms !== "number" ||
            !Number.isInteger(this.raw.timeout_ms) ||
            this.raw.timeout_ms < 1 ||
            this.raw.timeout_ms > 2_147_483_647
        )) return "'timeout_ms' must be an integer between 1 and 2147483647.";
        return undefined;
    }

    /** True if a shell command line is provided */
    get isShellMode(): boolean {
        return this.commandLine !== undefined;
    }

    /** True if an argv array with at least one element is provided */
    get isExecutableMode(): boolean {
        return Array.isArray(this.raw.argv) && (this.argv?.length ?? 0) > 0;
    }
}

export function runProcess(
    runProcessArgs: RunProcessArgs,
): SpawnPromise {
    const startTime = performance.now();

    const args = new RunProcessArgsHelper(runProcessArgs);
    const validationError = args.validationError;
    if (validationError) return Promise.resolve(errorResult(validationError));

    const options: SpawnOptions = {
        // spawn options: https://nodejs.org/api/child_process.html#child_processspawncommand-args-options
        windowsHide: true,
    };
    if (args.cwd) {
        options.cwd = args.cwd;
    }

    let spawnCommand = "";
    let spawnArgs: string[] = [];
    if (args.isShellMode) {
        options.shell = true;
        spawnCommand = args.commandLine as string;
        spawnArgs = [];
    } else {
        options.shell = false;
        const argv = args.argv as string[];
        spawnCommand = argv[0];
        spawnArgs = argv.slice(1);
    }

    const logWithElapsedTime = (msg: string, ...rest: any[]) => {
        if (!is_verbose) return;

        const elapsed = ((performance.now() - startTime) / 1000).toFixed(3);
        verbose_log(`[${elapsed}s] ${msg}`, ...rest, spawnCommand, spawnArgs);
    };

    let child_pid;
    const promise: SpawnPromise = new Promise<CallToolResult>((resolve) => {
        if (args.stdin_text === undefined) {
            // PRN windowsHide on Windows, signal, killSignal
            // FYI spawn_options.stdio => default is perfect ['pipe', 'pipe', 'pipe'] 
            //     order: [STDIN, STDOUT, STDERR]
            //     https://nodejs.org/api/child_process.html#optionsstdio 
            //     'ignore' attaches /dev/null
            //     do not set 'inherit' (causes ripgrep to see STDIN socket and search it, thus hanging)
            options.stdio = ['ignore', 'pipe', 'pipe'];
        }

        // remove timeout on spawn options (if set) so the built‑in spawn timeout does not interfere
        // Detached process groups let us kill the whole tree on POSIX. On
        // Windows, detaching cmd.exe can disconnect output from grandchildren
        // started by the shell (for example `whoami`), so keep it attached.
        options.detached = process.platform !== "win32";

        let settled = false;
        let timedOut = false;
        let timer: NodeJS.Timeout | null = null;
        const settle = (result: SpawnFailure | SpawnResult) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(resultFor(result));
        };

        let child: ReturnType<typeof spawn>;
        try {
            child = spawn(spawnCommand, spawnArgs, options);
        } catch (error) {
            const spawnError = error as NodeJS.ErrnoException;
            settle({
                stdout: "",
                stderr: "",
                code: spawnError.code,
                message: spawnError.message,
            });
            return;
        }
        logWithElapsedTime(`START SPAWN child.pid: ${child.pid}`);
        child_pid = child.pid;

        const stdoutDecoder = new StringDecoder("utf8");
        const stderrDecoder = new StringDecoder("utf8");
        let stdout = "";
        let stderr = "";
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let stdoutTruncated = false;
        let stderrTruncated = false;
        let outputFinished = false;
        const maxOutputBytes = 1_048_576;
        const finishOutput = () => {
            if (outputFinished) return;
            outputFinished = true;
            const stdoutTail = stdoutDecoder.end();
            const stderrTail = stderrDecoder.end();
            if (!stdoutTruncated) stdout += stdoutTail;
            if (!stderrTruncated) stderr += stderrTail;
        };

        if (child.stdin && args.stdin_text !== undefined) {
            // A process may exit before consuming its input. Handle the resulting
            // EPIPE so a broken stdin pipe cannot become an uncaught error in
            // the MCP server process.
            child.stdin.on("error", (err: NodeJS.ErrnoException) => {
                if (err.code !== "EPIPE") {
                    logWithElapsedTime("STDIN_ERROR", err);
                }
            });
            child.stdin.write(args.stdin_text);
            child.stdin.end();
        }

        if (child.stdout) {
            child.stdout.on("data", (chunk: Buffer) => {
                const remaining = Math.max(0, maxOutputBytes - stdoutBytes);
                const kept = chunk.subarray(0, remaining);
                stdout += stdoutDecoder.write(kept);
                stdoutBytes += chunk.length;
                if (chunk.length > remaining) stdoutTruncated = true;
            });
        }

        if (child.stderr) {
            child.stderr.on("data", (chunk: Buffer) => {
                const remaining = Math.max(0, maxOutputBytes - stderrBytes);
                const kept = chunk.subarray(0, remaining);
                stderr += stderrDecoder.write(kept);
                stderrBytes += chunk.length;
                if (chunk.length > remaining) stderrTruncated = true;
            });
        }

        child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
            // child process streams MAY still be open when EXIT is emitted (use close if need to ensure they're closed)
            // "close" will come after "exit" once process is terminated + streams are closed
            // so for now use "close" to determine if process was terminated too, that way you can access STDOUT/STDERR reliably for returning full output to agent
            logWithElapsedTime("EXIT", { code, signal });
        });
        child.on("spawn", () => {
            // emitted after child process starts successfully
            // if child doesn't start, error emitted instead
            // emitted BEFORE any data received via stdout/stderr
            logWithElapsedTime("SPAWN")
        });

        // Timeout handling – kill the whole process group after the supplied timeout.
        timer = setTimeout(() => {
            timedOut = true;
            if (process.platform !== "win32") {
                if (child.pid) { try { process.kill(-child.pid, "SIGTERM"); } catch (_) {} }
                const killTimeout = setTimeout(() => {
                    if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch (_) {} }
                }, 2000);
                child.once("close", () => clearTimeout(killTimeout));
            } else {
                if (child.pid) {
                    killWindowsProcessTree(child.pid, () => child.kill("SIGTERM"));
                } else {
                    child.kill("SIGTERM");
                }
            }
        }, args.timeoutMs);

        child.on("error", (err: Error) => {
            logWithElapsedTime("ERROR");
            finishOutput();
            // ChildProcess 'error' docs: https://nodejs.org/api/child_process.html#event-error
            // error running process
            // IIUC not just b/c of command failed w/ non-zero exit code
            const result: SpawnFailure = {
                stdout,
                stderr,
                //
                // one of these will always be non-null
                code: (err as any).code, // set if process exited, else null
                signal: (err as any).signal, // set if process was terminated by signal, else null
                //
                message: err.message,
                timedOut,
                stdoutTruncated,
                stderrTruncated,
                // ? killed: (err as any).killed
            };
            logWithElapsedTime("ERROR_RESULT", result);
            settle(result);
        });

        child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
            logWithElapsedTime("CLOSE");
            finishOutput();
            // ChildProcess 'close' docs: https://nodejs.org/api/child_process.html#event-close
            //   'close' is after child process ends AND stdio streams are closed
            //   - after 'exit' or 'error'

            //   either code is set, or signal, but NOT BOTH
            //   signal if process killed
            // FYI close does not mean code==0
            const result: SpawnResult = {
                stdout,
                stderr,
                //
                code: timedOut ? undefined : (code ?? undefined),
                signal: timedOut ? "SIGTERM" : (signal ?? undefined),
                timedOut,
                stdoutTruncated,
                stderrTruncated,
                //
            };
            logWithElapsedTime("CLOSE_RESULT", result);
            settle(result);
        });
    });
    // FYI later (when needed) I can map this onto the promise that comes back from runProcess too (and tie into that unit test I have that needs pid to terminate it)
    // Resolve the underlying spawn result, then map to CallToolResult including PID.
    promise.pid = child_pid;
    return promise
}
