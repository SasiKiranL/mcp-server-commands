import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { SpawnFailure, SpawnResult } from "./run_process.js";

export function resultFor(spawnResult: SpawnFailure | SpawnResult): CallToolResult {
    const result = {
        exit_code: spawnResult.code ?? null,
        signal: spawnResult.signal ?? null,
        stdout: spawnResult.stdout,
        stderr: spawnResult.stderr,
        error: "message" in spawnResult ? (spawnResult.message ?? null) : null,
        timed_out: spawnResult.timedOut ?? false,
        stdout_truncated: spawnResult.stdoutTruncated ?? false,
        stderr_truncated: spawnResult.stderrTruncated ?? false,
    };

    const lines: string[] = [];
    lines.push(`Exit code: ${result.exit_code === null ? "unavailable" : result.exit_code}`);
    if (result.signal) lines.push(`Signal: ${result.signal}`);
    if (result.timed_out) lines.push("The command was stopped after its timeout.");
    if (result.error) lines.push(`Error: ${result.error}`);
    if (result.stdout) lines.push(`STDOUT:\n${result.stdout}`);
    if (result.stderr) lines.push(`STDERR:\n${result.stderr}`);
    if (result.stdout_truncated) lines.push("STDOUT was truncated at the 1 MiB output limit.");
    if (result.stderr_truncated) lines.push("STDERR was truncated at the 1 MiB output limit.");

    const response: CallToolResult = {
        content: [{ type: "text", text: lines.join("\n\n") }],
        structuredContent: result,
    };
    if (result.timed_out || result.signal !== null || result.error !== null || result.exit_code !== 0) {
        response.isError = true;
    }
    return response;
}

export function errorResult(message: string): CallToolResult {
    return {
        isError: true,
        content: [{ type: "text", text: `Error: ${message}` }],
    };
}
