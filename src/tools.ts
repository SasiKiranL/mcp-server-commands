import os from "os";
import {
    CallToolRequestSchema,
    CallToolResult,
    ListToolsRequestSchema,
    ListToolsResult,
} from "@modelcontextprotocol/sdk/types.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { verbose_log } from "./logging.js";
import { runProcess } from "./run_process.js";

const commonProperties = {
    cwd: {
        type: "string",
        minLength: 1,
        description: "Optional working directory; defaults to the MCP server process's current directory.",
    },
    stdin_text: {
        type: "string",
        description: "Optional text to write to stdin; stdin is closed after the text is sent.",
    },
    timeout_ms: {
        type: "integer",
        minimum: 1,
        maximum: 2_147_483_647,
        description: "Optional timeout in milliseconds (default: 30000).",
    },
};

const commandTool = {
    name: "run_shell_command",
    title: "Run Shell Command",
    description:
        `Run a command line through the default shell on this ${os.platform()} machine. ` +
        "Use this for shell syntax such as pipes, redirects, variables, and command chaining. " +
        "It normally uses cmd.exe on Windows and /bin/sh on Unix-like systems. " +
        "Captured output is decoded as UTF-8; Windows commands using legacy code pages may need their own UTF-8 mode for non-ASCII text. " +
        "For a specific program with literal arguments, use run_executable. " +
        "Each output stream is capped at 1 MiB; the structured result reports truncation.",
    annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
    },
    inputSchema: {
        type: "object" as const,
        properties: {
            command_line: {
                type: "string",
                minLength: 1,
                description: "One command line interpreted by the default shell.",
            },
            ...commonProperties,
        },
        required: ["command_line"],
        additionalProperties: false,
    },
    outputSchema: {
        type: "object" as const,
        properties: {
            exit_code: { type: ["integer", "string", "null"] },
            signal: { type: ["string", "null"] },
            stdout: { type: "string" },
            stderr: { type: "string" },
            error: { type: ["string", "null"] },
            timed_out: { type: "boolean" },
            stdout_truncated: { type: "boolean" },
            stderr_truncated: { type: "boolean" },
        },
        required: ["exit_code", "signal", "stdout", "stderr", "error", "timed_out", "stdout_truncated", "stderr_truncated"],
        additionalProperties: false,
    },
};

const executableTool = {
    name: "run_executable",
    title: "Run Executable",
    description:
        `Run a program directly on this ${os.platform()} machine without a shell. ` +
        "Set argv[0] to the executable and each remaining item to one literal argument; " +
        "pipes, redirects, and other shell syntax are not interpreted. " +
        "Use this to select a shell explicitly, for example [\"pwsh\", \"-NoProfile\", \"-Command\", \"Get-Location\"]. " +
        "Each output stream is capped at 1 MiB; the structured result reports truncation.",
    annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
    },
    inputSchema: {
        type: "object" as const,
        properties: {
            argv: {
                type: "array",
                minItems: 1,
                items: { type: "string" },
                description: "Executable and literal arguments, e.g. [\"git\", \"status\", \"--short\"].",
            },
            ...commonProperties,
        },
        required: ["argv"],
        additionalProperties: false,
    },
    outputSchema: {
        type: "object" as const,
        properties: {
            exit_code: { type: ["integer", "string", "null"] },
            signal: { type: ["string", "null"] },
            stdout: { type: "string" },
            stderr: { type: "string" },
            error: { type: ["string", "null"] },
            timed_out: { type: "boolean" },
            stdout_truncated: { type: "boolean" },
            stderr_truncated: { type: "boolean" },
        },
        required: ["exit_code", "signal", "stdout", "stderr", "error", "timed_out", "stdout_truncated", "stderr_truncated"],
        additionalProperties: false,
    },
};

function wrongModeError(
    args: Record<string, unknown>,
    expectedKey: "command_line" | "argv",
): CallToolResult | undefined {
    const unexpectedKey = expectedKey === "command_line" ? "argv" : "command_line";
    if (Object.prototype.hasOwnProperty.call(args, unexpectedKey)) {
        const expectedTool = unexpectedKey === "command_line" ? "run_shell_command" : "run_executable";
        return {
            isError: true,
            content: [{
                type: "text",
                text: `This tool does not accept '${unexpectedKey}'. Use ${expectedTool} with '${unexpectedKey}'.`,
            }],
        };
    }
    return undefined;
}

async function executeTool(
    name: string,
    args: Record<string, unknown>,
): Promise<CallToolResult> {
    const result = await runProcess(args);
    verbose_log("INFO: ToolResponse", { name, result });
    return result;
}

export function registerTools(server: Server) {
    server.setRequestHandler(ListToolsRequestSchema, async (): Promise<ListToolsResult> => {
        verbose_log("INFO: ListTools");
        return {
            tools: [commandTool, executableTool],
        };
    });

    server.setRequestHandler(
        CallToolRequestSchema,
        async (request): Promise<CallToolResult> => {
            verbose_log("INFO: ToolRequest", request);
            const args = request.params.arguments ?? {};
            switch (request.params.name) {
                case "run_shell_command": {
                    const error = wrongModeError(args, "command_line");
                    if (error) return error;
                    return executeTool(request.params.name, args);
                }
                case "run_executable": {
                    const error = wrongModeError(args, "argv");
                    if (error) return error;
                    return executeTool(request.params.name, args);
                }
                // Keep accepting the old combined tool for clients that cached
                // or persisted its definition. It is intentionally not listed.
                case "run_process":
                    return executeTool(request.params.name, args);
                default:
                    throw new Error(`Unknown tool: ${request.params.name}`);
            }
        },
    );
}
